package sh.paseo.livestatus.push

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.paseo.livestatus.Fixtures
import sh.paseo.livestatus.Group
import sh.paseo.livestatus.StatusCounts

class HostSummaryTest {
  private fun fixture(name: String) = requireNotNull(HostSummary.parse(Fixtures.json(name))) { name }

  // K-H1
  @Test fun parsesBasicFixture() {
    val s = fixture("push-host-basic")
    assertEquals("srv_test1", s.sid)
    assertEquals("b1", s.boot)
    assertEquals(3L, s.seq)
    assertEquals(1797800000000L, s.at)
    assertFalse(s.hb)
    assertFalse(s.off)
    assertEquals("gtr9", s.h)
    assertEquals(StatusCounts(1, 2, 1), s.counts)
    assertEquals(listOf(Group.DECISION, Group.REVIEW, Group.REVIEW, Group.RUNNING), s.items.map { it.group })
    val first = s.items[0]
    assertEquals("srv_test1", first.serverId)
    assertEquals("agent-d1", first.agentId)
    assertEquals("question", first.kind)
    assertEquals("배포 스크립트 정리", first.title)
    assertEquals("paseo-patch", first.project)
    assertEquals("질문: 지금 배포할까요?", first.detail)
    assertEquals("gtr9", first.host)
    assertEquals(1797799900000L, first.since)
  }

  // K-H2
  @Test fun parsesHeartbeatAndOff() {
    val hb = fixture("push-host-heartbeat")
    assertTrue(hb.hb)
    assertEquals(4L, hb.seq)
    assertEquals(1797800600000L, hb.at)
    assertEquals(StatusCounts(0, 0, 0), hb.counts)
    assertTrue(hb.items.isEmpty())
    val off = fixture("push-host-off")
    assertTrue(off.off)
    assertEquals(5L, off.seq)
    assertEquals(StatusCounts(1, 2, 1), off.counts)
    assertEquals(4, off.items.size)
  }

  // K-H3
  @Test fun rejectsForeignTypeVersionMissingSidAndGarbage() {
    val ok = Fixtures.json("push-host-basic")
    assertNull(HostSummary.parse(JSONObject(ok).put("t", "other").toString()))
    assertNull(HostSummary.parse(JSONObject(ok).put("v", 2).toString()))
    assertNull(HostSummary.parse(JSONObject(ok).apply { remove("sid") }.toString()))
    assertNull(HostSummary.parse(JSONObject(ok).put("sid", "  ").toString()))
    assertNull(HostSummary.parse(JSONObject(ok).apply { remove("c") }.toString()))
    assertNull(HostSummary.parse(JSONObject(ok).put("c", JSONArray().put(1)).toString()))
    assertNull(HostSummary.parse(JSONObject(ok).apply { remove("i") }.toString()))
    assertNull(HostSummary.parse("not json"))
    assertNull(HostSummary.parse("{\"t\":\"paseo.ls.host\",\"v\":1,"))
  }

  // K-H4
  @Test fun lenientOnCountsItemsAndLongStrings() {
    val o = JSONObject(Fixtures.json("push-host-basic"))
    o.put("c", JSONArray().put(-3).put(2).put(-1))
    val base = o.getJSONArray("i").getJSONObject(0)
    val arr = JSONArray()
    arr.put(JSONObject(base.toString()).put("ti", "가".repeat(100)))
    arr.put(JSONObject(base.toString()).apply { remove("a") })
    arr.put(JSONObject(base.toString()).put("a", "agent-x").put("g", "z"))
    for (n in 0 until 35) arr.put(JSONObject(base.toString()).put("a", "agent-$n"))
    o.put("i", arr)
    val s = requireNotNull(HostSummary.parse(o.toString()))
    assertEquals(StatusCounts(0, 2, 0), s.counts)
    assertEquals(30, s.items.size)
    assertTrue(s.items.none { it.agentId == "agent-x" })
    val title = s.items[0].title
    assertEquals(60, title.codePointCount(0, title.length))
    assertTrue(title.endsWith("…"))
  }

  // K-H5
  @Test fun parsesNtfyFrames() {
    val open = NtfyEvent.parse("""{"id":"o1","time":1797800000,"event":"open","topic":"overlaypoc-ls-abc"}""")
    assertNotNull(open)
    assertEquals(NtfyEvent.OPEN, open!!.event)
    assertNull(open.summary)
    val ka = NtfyEvent.parse("""{"id":"k1","time":1797800045,"event":"keepalive","topic":"overlaypoc-ls-abc"}""")
    assertEquals(NtfyEvent.KEEPALIVE, ka!!.event)
    assertEquals(1797800045L, ka.timeSec)

    val body = Fixtures.json("push-host-basic")
    val frame = JSONObject().put("id", "m1").put("time", 1797800001).put("event", "message")
      .put("topic", "overlaypoc-ls-abc").put("message", body).toString()
    val msg = NtfyEvent.parse(frame)!!
    assertEquals("m1", msg.id)
    assertEquals(3L, msg.summary!!.seq)

    val foreign = JSONObject(frame).put("message", "hello").toString()
    val f = NtfyEvent.parse(foreign)!!
    assertEquals(NtfyEvent.MESSAGE, f.event)
    assertNull(f.summary)

    assertNull(NtfyEvent.parse("garbage"))
    assertNull(NtfyEvent.parse("""{"id":"x"}"""))
  }
}
