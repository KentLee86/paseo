package sh.paseo.livestatus

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StatusSnapshotTest {
  @Test fun parsesAllFixtures() {
    val expected = mapOf(
      "normal" to StatusCounts(0, 2, 3), "decision" to StatusCounts(2, 2, 3), "clear" to StatusCounts(0, 0, 3),
      "empty" to StatusCounts(0, 0, 0), "long" to StatusCounts(4, 10, 20), "offline" to StatusCounts(2, 2, 3),
    )
    for ((name, counts) in expected) {
      val s = Fixtures.snapshot(name)
      assertEquals(name, counts, s.counts)
      assertEquals(name, 1, s.v)
    }
    assertEquals(30, Fixtures.snapshot("long").items.size)
    assertEquals(HostsSummary(3, 0), Fixtures.snapshot("offline").hosts)
  }

  @Test fun rejectsWrongVersionBrokenJsonAndMissingItems() {
    val ok = JSONObject(Fixtures.json("normal"))
    assertNull(StatusSnapshot.parse(JSONObject(ok.toString()).put("v", 2).toString()))
    assertNull(StatusSnapshot.parse("{\"v\":1, \"updatedAt\": "))
    assertNull(StatusSnapshot.parse(JSONObject(ok.toString()).apply { remove("items") }.toString()))
    assertNull(StatusSnapshot.parse(JSONObject(ok.toString()).apply { remove("counts") }.toString()))
  }

  @Test fun capsItemsAt30AndDropsUnknownGroups() {
    val o = JSONObject(Fixtures.json("long"))
    val arr = o.getJSONArray("items")
    arr.put(JSONObject(arr.getJSONObject(0).toString()).put("agentId", "extra"))
    assertEquals(31, arr.length())
    assertEquals(30, StatusSnapshot.parse(o.toString())!!.items.size)

    val one = JSONObject(Fixtures.json("normal"))
    val items = JSONArray().put(JSONObject(one.getJSONArray("items").getJSONObject(0).toString()).put("group", "weird"))
      .put(one.getJSONArray("items").getJSONObject(1))
    val parsed = StatusSnapshot.parse(one.put("items", items).toString())!!
    assertEquals(1, parsed.items.size)
    assertEquals(Group.REVIEW, parsed.items[0].group)
  }

  @Test fun clipsLongStringsByCodePoint() {
    val o = JSONObject(Fixtures.json("normal"))
    o.getJSONArray("items").getJSONObject(0).put("title", "가".repeat(100)).put("project", "🙂".repeat(40))
    val item = StatusSnapshot.parse(o.toString())!!.items[0]
    assertEquals(60, item.title.codePointCount(0, item.title.length))
    assertTrue(item.title.endsWith("…"))
    assertEquals(32, item.project.codePointCount(0, item.project.length))
    assertEquals("a b", StatusSnapshot.clip("  a \n\t b ", 10))
  }

  @Test fun negativeCountsBecomeZero() {
    val o = JSONObject(Fixtures.json("normal"))
    o.getJSONObject("counts").put("review", -3)
    o.getJSONObject("hosts").put("online", 9)
    val s = StatusSnapshot.parse(o.toString())!!
    assertEquals(0, s.counts.review)
    assertEquals(3, s.hosts.online)
  }

  @Test fun roundTripsAndComparesIgnoringUpdatedAt() {
    val s = Fixtures.snapshot("decision")
    val back = StatusSnapshot.parse(s.toJson())
    assertNotNull(back)
    assertEquals(s, back)
    assertTrue(s.sameContent(s.copy(updatedAt = 1)))
    assertFalse(s.sameContent(s.copy(counts = s.counts.copy(review = 9))))
  }

  @Test fun throttleDelaysWithinInterval() {
    var now = 1_000L
    val t = FanoutThrottle(300) { now }
    assertEquals(0, t.delayMs())
    t.mark()
    now += 100
    assertEquals(200, t.delayMs())
    now += 200
    assertEquals(0, t.delayMs())
  }

  @Test fun placeShowsHostOnlyWhenProjectIsAmbiguous() {
    fun item(server: String, project: String) = StatusItem(server, "a-$server-$project", Group.RUNNING, "running", "t", project, "", "host-$server", 1)
    val jobs1 = item("1", "jobs")
    val jobs2 = item("2", "jobs")
    val other = item("2", "codecad")
    val all = listOf(jobs1, jobs2, other)
    assertEquals("jobs · host-1", placeLabel(jobs1, all))
    assertEquals("codecad", placeLabel(other, all))
    assertEquals("jobs", placeLabel(jobs1, listOf(jobs1, other, item("1", "jobs"))))
    assertEquals("host-2", placeLabel(item("2", ""), all))
  }
}
