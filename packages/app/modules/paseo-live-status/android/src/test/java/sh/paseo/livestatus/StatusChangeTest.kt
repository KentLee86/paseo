package sh.paseo.livestatus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.paseo.livestatus.overlay.ChangeDetector
import sh.paseo.livestatus.overlay.PillMode
import sh.paseo.livestatus.overlay.PillStrings
import sh.paseo.livestatus.overlay.RevealMode
import sh.paseo.livestatus.overlay.StatusChange
import sh.paseo.livestatus.overlay.pillModel
import sh.paseo.livestatus.overlay.withChange

class StatusChangeTest {
  private val detector = ChangeDetector()
  private val s = PillStrings.KO

  private fun item(id: String, group: String, host: String = "h1", detail: String = "", kind: String = "", since: Long = 1) =
    StatusItem(host, id, group, kind, "제목 $id", "프로젝트", detail, host, since)

  private fun countsOf(items: List<StatusItem>) = StatusCounts(
    items.count { it.group == Group.DECISION }, items.count { it.group == Group.REVIEW }, items.count { it.group == Group.RUNNING },
  )

  /** [hidden] 은 목록에서 잘려 건수로만 남은 실행 중 채팅 수. */
  private fun snap(vararg items: StatusItem, online: Set<String> = setOf("h1"), hosts: Set<String> = setOf("h1"), hidden: Int = 0): StatusSnapshot {
    val list = items.toList()
    val entries = hosts.map { h ->
      val c = countsOf(list.filter { it.serverId == h })
      HostEntry(h, h, h in online, if (h == "h1") c.copy(running = c.running + hidden) else c)
    }
    val c = countsOf(list)
    return StatusSnapshot(1, 0, HostsSummary(hosts.size, online.size), c.copy(running = c.running + hidden), list, entries)
  }

  private fun next(s: StatusSnapshot, mode: RevealMode = RevealMode.ALL, f: Freshness = Freshness.LIVE): StatusChange? = detector.next(s, f, mode)

  @Test fun firstSnapshotIsBaselineAndSameContentIsQuiet() {
    assertNull(next(snap(item("a", Group.RUNNING))))
    assertNull(next(snap(item("a", Group.RUNNING))))
  }

  @Test fun reportsStartFinishDecisionAndDisappearance() {
    next(snap())
    assertEquals("실행 중 · 제목 a", next(snap(item("a", Group.RUNNING, detail = "실행 중")))!!.headline(s))
    assertEquals("권한 요청 · 제목 a", next(snap(item("a", Group.DECISION, detail = "권한 요청: rm")))!!.headline(s))
    assertEquals("완료 · 제목 a", next(snap(item("a", Group.REVIEW, detail = "완료", kind = "finished")))!!.headline(s))
    assertEquals("확인됨 · 제목 a", next(snap())!!.headline(s))
  }

  @Test fun secondRequestFromSameChatIsNewButWaitingIsNot() {
    next(snap(item("a", Group.DECISION, detail = "질문: 하나"), item("b", Group.RUNNING, kind = "running")))
    assertNotNull(next(snap(item("a", Group.DECISION, detail = "질문: 둘"), item("b", Group.RUNNING, kind = "running"))))
    assertNull(next(snap(item("a", Group.DECISION, detail = "질문: 둘"), item("b", Group.RUNNING, kind = "waiting", since = 9))))
  }

  @Test fun mostUrgentChangeWins() {
    next(snap(item("gone", Group.RUNNING), item("run", Group.REVIEW)))
    val c = next(snap(
      item("ask", Group.DECISION), item("err", Group.REVIEW, kind = "error"), item("done", Group.REVIEW), item("run", Group.RUNNING),
    ))
    assertEquals("ask", c!!.item.agentId)
  }

  @Test fun importantModeSkipsStartsAndDisappearances() {
    next(snap(item("a", Group.RUNNING)))
    assertNull(next(snap(item("a", Group.RUNNING), item("b", Group.RUNNING)), RevealMode.IMPORTANT))
    assertNull(next(snap(item("b", Group.RUNNING)), RevealMode.IMPORTANT))
    assertEquals("b", next(snap(item("b", Group.REVIEW)), RevealMode.IMPORTANT)!!.item.agentId)
  }

  @Test fun offKeepsBaselineSoTurningOnDoesNotReplay() {
    next(snap(), RevealMode.OFF)
    assertNull(next(snap(item("a", Group.REVIEW)), RevealMode.OFF))
    assertNull(next(snap(item("a", Group.REVIEW))))
  }

  @Test fun connectingHostIsBaselineAndReturningHostIsCompared() {
    val both = setOf("h1", "h2")
    next(snap(item("a", Group.RUNNING), hosts = both))
    // 처음 붙은 컴퓨터의 목록은 변화가 아니다.
    assertNull(next(snap(item("a", Group.RUNNING), item("x", Group.RUNNING, "h2"), hosts = both, online = both)))
    // 끊기면 그 컴퓨터는 비교하지 않는다.
    assertNull(next(snap(item("a", Group.RUNNING), hosts = both)))
    assertEquals("x", next(snap(item("a", Group.RUNNING), item("x", Group.REVIEW, "h2"), hosts = both, online = both))!!.item.agentId)
  }

  @Test fun staleAndRefreshingContentIsNotCompared() {
    next(snap(item("a", Group.RUNNING)))
    assertNull(next(snap(), f = Freshness.STALE))
    assertNull(next(snap(), f = Freshness.REFRESHING))
    assertNull(next(snap(item("a", Group.RUNNING))))
  }

  @Test fun switchingBetweenFullAndCutListsIsQuiet() {
    val long = "권한 요청: " + "가".repeat(70)
    val full = snap(item("d", Group.DECISION, detail = long), item("a", Group.RUNNING), item("b", Group.RUNNING))
    val cut = snap(item("d", Group.DECISION, detail = long.take(59) + "…"), item("a", Group.RUNNING), hidden = 1)
    next(full)
    assertNull(next(cut))
    assertNull(next(full))
    // 잘린 목록에서도 건수가 늘면 변화다.
    next(cut)
    assertEquals("c", next(snap(item("d", Group.DECISION, detail = long), item("c", Group.RUNNING), hidden = 2))!!.item.agentId)
  }

  @Test fun snapshotWithoutHostListIsComparedAsOneHost() {
    val a = snap(item("a", Group.RUNNING)).copy(hostList = null)
    next(a)
    assertTrue(next(snap().copy(hostList = null))!!.gone)
  }

  @Test fun headlineShowsInEveryModeExceptStale() {
    val clear = pillModel(Fixtures.snapshot("clear"), Freshness.LIVE, 0, s)
    assertNull(clear.headline)
    assertEquals("완료 · 제목", clear.withChange("완료 · 제목").headline)
    assertEquals(clear, clear.withChange(null))
    val decision = pillModel(Fixtures.snapshot("decision"), Freshness.LIVE, 0, s)
    assertEquals("완료 · 제목", decision.withChange("완료 · 제목").headline)
    val stale = pillModel(Fixtures.snapshot("normal"), Freshness.STALE, 0, s)
    assertEquals(PillMode.STALE, stale.mode)
    assertNull(stale.withChange("완료 · 제목").headline)
  }
}
