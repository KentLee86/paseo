package sh.paseo.livestatus

import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LockPresentationTest {
  private val now = 1797800000000L // 2026-12-21 05:53:20 KST
  private val kst = TimeZone.getTimeZone("Asia/Seoul")
  private val full = LockPrefs()
  private val liveUpdate = LockPrefs(notificationStyle = LockPrefs.STYLE_LIVE_UPDATE)

  private fun of(
    name: String,
    f: Freshness = Freshness.LIVE,
    prefs: LockPrefs = full,
    s: StatusSnapshot = Fixtures.snapshot(name),
    fontScale: Float = 1f,
  ) = LockPresentation.of(s, now, prefs, f, kst, fontScale = fontScale)

  @Test fun decisionFixture() {
    val p = of("decision", prefs = liveUpdate)
    // 색 순서는 Paseo 와 같다: 결정 호박, 검토(완료) 녹색, 실행 파랑
    assertEquals("🟠 결정 2 · 🟢 리뷰 2 · 🔵 진행 3", p.title)
    assertEquals("플로팅 창 POC · 권한 요청: adb install 실행", p.text)
    assertEquals("결정 2", p.chip)
    assertEquals(Accent.DECISION, p.accent)
    assertTrue(p.promote)
    assertEquals(Target("srv-gtr9", "agent-paseo-patch"), p.primary)
    assertEquals("AE01 파형 보고서", p.secondary?.title)
    val lines = p.bigText!!.lines()
    assertEquals(6, lines.size)
    assertEquals("🟠 플로팅 창 POC  권한 요청", lines[0])
    assertEquals("🟠 AE01 파형 보고서  질문", lines[1])
    assertEquals("🟢 브래킷 간섭 검사  codecad", lines[2])
    assertEquals("🔴 DRC 정리  오류", lines[3])
    assertEquals("🔵 PDF 내보내기  formary", lines[4])
    assertEquals("외 2건", lines[5])
    assertEquals(1797799580000L, p.whenMs) // 결정 항목 since 최솟값
    assertNull(p.subText)
    assertEquals("플로팅 창 POC", p.rows[0].title)
    assertEquals("권한 요청: adb install 실행 · paseo-patch", p.rows[0].line2)
  }

  @Test fun notifLineKeepsTitleFirstAndOneLineWide() {
    fun item(group: String, kind: String, title: String, project: String = "jobs-desk") =
      StatusItem("s", "a", group, kind, title, project, "", "desk", 1)
    fun line(i: StatusItem, units: Float = LockPresentation.LINE_UNITS) = LockPresentation.notifLine(i, i.project, units)
    fun used(l: NotifLine) = 1.3f + LockPresentation.widthUnits(l.title) + if (l.extra.isEmpty()) 0f else 0.6f + LockPresentation.widthUnits(l.extra) * 0.86f
    val long = "케이블이 지금은 SD 카드도 있고 전원도 같이 들어가는지 확인"

    // 제목이 길면 프로젝트가 빠지고, 결정·오류의 상태 글은 남는다.
    assertEquals("", line(item(Group.RUNNING, "running", long)).extra)
    assertEquals("jobs-desk", line(item(Group.RUNNING, "running", "짧은 제목")).extra)
    assertEquals("계획 승인", line(item(Group.DECISION, "plan", long)).extra)
    assertEquals("오류", line(item(Group.REVIEW, "error", long)).extra)
    for (scale in listOf(0.9f, 1f, 1.3f)) for (g in listOf(Group.DECISION to "question", Group.REVIEW to "finished", Group.RUNNING to "waiting")) {
      val l = line(item(g.first, g.second, long), LockPresentation.LINE_UNITS / scale)
      assertTrue("$scale $l", used(l) <= LockPresentation.LINE_UNITS / scale + 0.01f)
      assertTrue("$scale $l", l.title.startsWith("케이블이") && l.title.endsWith("…"))
    }
    assertEquals("jobs-desk", line(item(Group.RUNNING, "running", "")).title)
    // 이모지가 반으로 갈리지 않는다.
    assertEquals("😀😀…", LockPresentation.clipUnits("😀😀😀😀", 3f))
  }

  @Test fun reviewOnly() {
    val p = of("normal")
    assertEquals("🟢 리뷰 2 · 🔵 진행 3", p.title)
    assertEquals("리뷰 2", p.chip)
    assertEquals(Accent.REVIEW, p.accent)
    assertEquals(Target("srv-gtr9", "agent-codecad"), p.primary)
    assertEquals(now, p.whenMs)
  }

  @Test fun runningOnlyAndAllClear() {
    val g = of("clear", prefs = liveUpdate)
    assertEquals("🔵 진행 3", g.title)
    assertEquals("진행 3", g.chip)
    assertNull(g.primary)
    assertTrue(g.promote)
    val e = of("empty")
    assertEquals("모두 처리됨", e.title)
    assertEquals("결정·리뷰할 채팅이 없습니다", e.text)
    assertFalse(e.promote)
    assertNull(e.chip)
    assertEquals("모두 처리됨", e.widgetFooter(0))
  }

  @Test fun longList() {
    val p = of("long")
    assertEquals("🟠 결정 4 · 🟢 리뷰 10 · 🔵 진행 20", p.title)
    assertEquals(5, p.rows.size)
    p.rows.forEach { assertTrue(it.notifLine.plain, LockPresentation.widthUnits(it.notifLine.title) <= LockPresentation.LINE_UNITS) }
    assertTrue(p.bigText!!.endsWith("외 29건"))
    assertEquals("외 32건", p.widgetFooter(2))
    val big = Fixtures.snapshot("long").let { it.copy(counts = it.counts.copy(decision = 120)) }
    assertEquals("결정 99+", of("long", s = big).chip)
  }

  @Test fun countsOnly() {
    val p = of("decision", prefs = LockPrefs(detailFull = false))
    assertEquals("Paseo를 열어 확인하세요", p.text)
    assertNull(p.bigText)
    assertNull(p.secondary)
    assertNull(p.widgetFooter(0))
    assertNotEquals(of("decision").signature, p.signature)
  }

  @Test fun staleAndNoSource() {
    val st = of("decision", Freshness.STALE)
    assertEquals("연결 끊김 · 05:53 기준", st.subText)
    // 마지막 LIVE 시각이 있으면 updatedAt 대신 그것을 쓴다(알약 꼬리와 같은 기준).
    val st12 = LockPresentation.of(Fixtures.snapshot("decision"), now, full, Freshness.STALE, kst, lastLiveMs = now - 12 * 60_000L)
    assertEquals("연결 끊김 · 05:41 기준", st12.subText)
    assertEquals(Accent.IDLE, st.accent)
    assertFalse(st.promote)
    assertEquals(LockState.STALE, st.state)
    assertEquals("🟠 결정 2 · 🟢 리뷰 2 · 🔵 진행 3", st.title)
    assertEquals(LockState.NORMAL, of("decision", Freshness.REFRESHING).state)
    val ns = of("decision", Freshness.NO_SOURCE)
    assertEquals("Paseo 연결 대기 중", ns.title)
    assertEquals("앱을 열면 진행 상황이 표시됩니다", ns.text)
    assertNull(ns.chip)
    assertNull(ns.primary)
    assertFalse(ns.promote)
    val partial = of("decision", s = Fixtures.snapshot("decision").copy(hosts = HostsSummary(3, 2)))
    assertNull(partial.subText)
  }

  @Test fun widgetRowsFitTheirHeightAtLargerFonts() {
    // 4×2 위젯(높이 약 209dp): 글꼴 1.0 에서 2줄, 1.3 에서는 2줄이 넘치므로 1줄
    fun rowsAt(h: Float, scale: Float) = (1..LockPresentation.MAX_LINES).lastOrNull { h >= LockPresentation.widgetMinHeightDp(it, scale) } ?: 0
    assertEquals(2, rowsAt(209f, 1f))
    assertEquals(1, rowsAt(209f, 1.3f))
    assertEquals(0, rowsAt(110f, 1f))
    assertEquals(5, rowsAt(340f, 1f))
    // 폰의 글꼴 0.9: 셋째 줄은 잘리므로 2줄
    assertEquals(2, rowsAt(209f, 0.9f))
    // API 34 에서 잰 실제 높이(고정부 97.8/117.7, 줄 39.8/56.5dp)보다 작게 잡으면 마지막 줄이 잘린다
    for (rows in 1..LockPresentation.MAX_LINES) {
      assertTrue(LockPresentation.widgetMinHeightDp(rows, 0.9f) >= 97.8f + rows * 39.8f)
      assertTrue(LockPresentation.widgetMinHeightDp(rows, 1.3f) >= 117.7f + rows * 56.5f)
    }
  }

  @Test fun promotePolicy() {
    assertFalse(of("normal", prefs = LockPrefs(promote = "decision", notificationStyle = LockPrefs.STYLE_LIVE_UPDATE)).promote)
    assertTrue(of("decision", prefs = LockPrefs(promote = "decision", notificationStyle = LockPrefs.STYLE_LIVE_UPDATE)).promote)
    assertFalse(of("decision", prefs = LockPrefs(promote = "off", notificationStyle = LockPrefs.STYLE_LIVE_UPDATE)).promote)
    assertFalse(of("decision", prefs = LockPrefs(promote = "active", notificationStyle = LockPrefs.STYLE_PICKER)).promote)
  }

  @Test fun liveStatusDefaultsToPromotableStyleWhereSupported() {
    fun prefs(saved: String?, sdk: Int) = LockPrefs(notificationStyle = LockPrefs.resolveStyle(saved, sdk))
    assertEquals("picker", prefs(null, 35).notificationStyle)
    assertTrue(of("decision", prefs = prefs(null, 36)).promote)
    assertTrue(of("normal", prefs = prefs("invalid", 37)).promote)
    assertFalse(of("decision", prefs = prefs("picker", 37)).promote)
    assertEquals("live_update", prefs("live_update", 35).notificationStyle)
  }

  @Test fun pickerDefaultModeAndDecisionFixture() {
    val p = of("decision")
    assertEquals(LockPrefs.STYLE_PICKER, LockPrefs().notificationStyle)
    assertEquals(LockPrefs.STYLE_PICKER, p.notificationStyle)
    assertFalse(p.promote)
    assertTrue(p.picker.collapsedCounts)
    assertNull(p.picker.collapsedText)
    assertNull(p.picker.collapsedSubText)
    assertTrue(p.picker.expandable)
    assertEquals(5, p.picker.rows.size)
    assertEquals(listOf(300, 301, 302, 303, 304), p.picker.rows.map { it.requestCode })
    assertTrue(p.picker.unusedRequestCodes.isEmpty())
    assertEquals("외 2건 · Paseo 열기", p.picker.footerText)
    assertEquals(listOf(Group.DECISION, Group.DECISION, Group.REVIEW, Group.REVIEW, Group.RUNNING), p.picker.rows.map { it.group })
    assertEquals("권한 요청", p.picker.rows[0].meta)
    assertEquals("질문", p.picker.rows[1].meta)
    assertEquals("codecad", p.picker.rows[2].meta)
    assertTrue(p.picker.rows[3].isError)
    assertEquals("오류", p.picker.rows[3].meta)
    assertEquals("formary", p.picker.rows[4].meta)
    assertNotEquals(p.signature, of("decision", prefs = liveUpdate).signature)
  }

  @Test fun pickerSingleFiveAndLongCounts() {
    val base = Fixtures.snapshot("clear")
    val one = base.copy(counts = StatusCounts(0, 0, 1), items = base.items.take(1))
    val p1 = of("clear", s = one)
    assertTrue(p1.picker.expandable)
    assertEquals(1, p1.picker.rows.size)
    assertEquals(300, p1.picker.rows[0].requestCode)
    assertEquals(listOf(301, 302, 303, 304), p1.picker.unusedRequestCodes)
    assertNull(p1.picker.footerText)

    val dec = Fixtures.snapshot("decision")
    val five = dec.copy(counts = StatusCounts(2, 2, 1), items = dec.items.take(5))
    val p5 = of("decision", s = five)
    assertEquals(5, p5.picker.rows.size)
    assertTrue(p5.picker.unusedRequestCodes.isEmpty())
    assertNull(p5.picker.footerText)
    assertTrue(LockPresentation.notifPickerHeightDp(5, 1.0f, false) <= LockPresentation.PICKER_MAX_HEIGHT_DP)

    val pLong = of("long")
    assertEquals(5, pLong.picker.rows.size)
    assertEquals("외 29건 · Paseo 열기", pLong.picker.footerText)
    assertTrue(LockPresentation.notifPickerHeightDp(5, 1.0f, true) <= LockPresentation.PICKER_MAX_HEIGHT_DP)
  }

  @Test fun pickerFontScaleFitsWithinHeightBudget() {
    val p10 = of("decision", fontScale = 1.0f)
    assertEquals(5, p10.picker.rows.size)
    assertTrue(p10.picker.unusedRequestCodes.isEmpty())
    assertEquals("외 2건 · Paseo 열기", p10.picker.footerText)
    assertTrue(LockPresentation.notifPickerHeightDp(5, 1.0f, true) <= LockPresentation.PICKER_MAX_HEIGHT_DP)

    val p13 = of("decision", fontScale = 1.3f)
    assertEquals(4, p13.picker.rows.size)
    assertEquals(listOf(304), p13.picker.unusedRequestCodes)
    assertEquals("외 3건 · Paseo 열기", p13.picker.footerText)
    assertTrue(LockPresentation.notifPickerHeightDp(4, 1.3f, true) <= LockPresentation.PICKER_MAX_HEIGHT_DP)
    assertTrue(LockPresentation.notifPickerHeightDp(5, 1.3f, true) > LockPresentation.PICKER_MAX_HEIGHT_DP)

    val p15 = of("decision", fontScale = 1.5f)
    assertEquals(3, p15.picker.rows.size)
    assertEquals(listOf(303, 304), p15.picker.unusedRequestCodes)
    assertEquals("외 4건 · Paseo 열기", p15.picker.footerText)
    assertTrue(LockPresentation.notifPickerHeightDp(3, 1.5f, true) <= LockPresentation.PICKER_MAX_HEIGHT_DP)
    assertTrue(LockPresentation.notifPickerHeightDp(4, 1.5f, true) > LockPresentation.PICKER_MAX_HEIGHT_DP)
    assertNotEquals(p10.signature, p13.signature)
    assertNotEquals(p13.signature, p15.signature)
  }

  @Test fun pickerCountsOnlyEmptyStaleAndNoSource() {
    val counts = of("decision", prefs = LockPrefs(detailFull = false, notificationStyle = LockPrefs.STYLE_PICKER))
    assertTrue(counts.picker.collapsedCounts)
    assertFalse(counts.picker.expandable)
    assertTrue(counts.picker.rows.isEmpty())
    assertNull(counts.picker.footerText)
    assertEquals(listOf(300, 301, 302, 303, 304), counts.picker.unusedRequestCodes)

    val empty = of("empty")
    assertFalse(empty.picker.collapsedCounts)
    assertEquals("모두 처리됨", empty.picker.collapsedText)
    assertNull(empty.picker.collapsedSubText)
    assertFalse(empty.picker.expandable)
    assertTrue(empty.picker.rows.isEmpty())
    assertEquals(listOf(300, 301, 302, 303, 304), empty.picker.unusedRequestCodes)

    val stale = LockPresentation.of(
      Fixtures.snapshot("decision"), now, full, Freshness.STALE, kst, lastLiveMs = now - 12 * 60_000L,
    )
    assertEquals(LockState.STALE, stale.state)
    assertFalse(stale.promote)
    assertTrue(stale.picker.collapsedCounts)
    assertEquals("연결 끊김 · 05:41 기준", stale.picker.collapsedSubText)
    assertTrue(stale.picker.expandable)
    assertEquals(5, stale.picker.rows.size)

    val ns = of("decision", Freshness.NO_SOURCE)
    assertFalse(ns.picker.collapsedCounts)
    assertEquals("Paseo 연결 대기 중 · 앱을 열면 표시됩니다", ns.picker.collapsedText)
    assertFalse(ns.picker.expandable)
    assertTrue(ns.picker.rows.isEmpty())
    assertEquals(listOf(300, 301, 302, 303, 304), ns.picker.unusedRequestCodes)
  }

  @Test fun pickerDeduplicatesProjectEqualToTitleAndFiltersBlankTargets() {
    val longTitle = "케이블이 지금은 SD 카드도 있고 전원도 같이 들어가는지 확인"
    val snap = StatusSnapshot(
      v = 1,
      updatedAt = now,
      hosts = HostsSummary(1, 1),
      counts = StatusCounts(0, 0, 3),
      items = listOf(
        StatusItem("", "agent-bad-1", Group.RUNNING, "running", "잘못된 서버", "proj", "", "desk", 1L),
        StatusItem("srv-1", "   ", Group.RUNNING, "running", "잘못된 에이전트", "proj", "", "desk", 2L),
        StatusItem("srv-1", "agent-ok", Group.RUNNING, "running", longTitle, longTitle, "", "desk", 3L),
      ),
    )
    val p = of("clear", s = snap)
    assertTrue(p.picker.expandable)
    assertEquals(1, p.picker.rows.size)
    assertEquals(0, p.picker.rows[0].slotIndex)
    assertEquals(300, p.picker.rows[0].requestCode)
    assertEquals(Target("srv-1", "agent-ok"), p.picker.rows[0].target)
    assertEquals(longTitle, p.picker.rows[0].title)
    assertEquals("", p.picker.rows[0].meta)

    val allInvalid = snap.copy(items = snap.items.take(2))
    val pBad = of("clear", s = allInvalid)
    assertFalse(pBad.picker.expandable)
    assertTrue(pBad.picker.rows.isEmpty())
  }

  @Test fun pickerRequestCodesDisjointAndTrackerCancelsStaleHandles() {
    val existingCodes = setOf(100, 101, 102, 199, 200, 201, 202, 203, 204)
    assertEquals(setOf(300, 301, 302, 303, 304, 310, 311), LockPresentation.ALL_PICKER_REQ_CODES)
    assertTrue(LockPresentation.ALL_PICKER_REQ_CODES.intersect(existingCodes).isEmpty())

    val cancelled = mutableListOf<String>()
    val tracker = PickerIntentTracker<String> { cancelled += it }

    // 1) 7건 게시: 311(헤더) + 300..304(5행) + 310(꼬리줄)
    val firstKeys = mapOf(
      311 to "app",
      300 to "agent:s1|a0",
      301 to "agent:s1|a1",
      302 to "agent:s1|a2",
      303 to "agent:s1|a3",
      304 to "agent:s1|a4",
      310 to "app",
    )
    tracker.prepare(firstKeys)
    firstKeys.forEach { (code, key) -> tracker.record(code, key, "h-$code-$key") }
    assertTrue(cancelled.isEmpty())
    assertEquals(setOf(300, 301, 302, 303, 304, 310, 311), tracker.activeRequestCodes)

    // 2) 동일 대상 재게시: 취소 없음
    tracker.prepare(firstKeys)
    firstKeys.forEach { (code, key) -> tracker.record(code, key, "h-$code-$key") }
    assertTrue(cancelled.isEmpty())

    // 3) 1건 축소 + 슬롯 300 의 agentUri 변경(a0 -> a4), 꼬리줄 제거: 옛 300·301..304·310 취소, 311 유지
    val shrunkKeys = mapOf(311 to "app", 300 to "agent:s1|a4")
    tracker.prepare(shrunkKeys)
    tracker.record(311, "app", "h-311-app")
    tracker.record(300, "agent:s1|a4", "h-300-agent:s1|a4")
    assertEquals(
      setOf("h-300-agent:s1|a0", "h-301-agent:s1|a1", "h-302-agent:s1|a2", "h-303-agent:s1|a3", "h-304-agent:s1|a4", "h-310-app"),
      cancelled.toSet(),
    )
    assertEquals(setOf(300, 311), tracker.activeRequestCodes)

    // 4) live_update 전환 또는 서비스 종료: 남은 핸들 모두 취소
    cancelled.clear()
    tracker.cancelAll()
    assertEquals(setOf("h-300-agent:s1|a4", "h-311-app"), cancelled.toSet())
    assertTrue(tracker.activeRequestCodes.isEmpty())
  }

  @Test fun signatureIgnoresUpdatedAt() {
    val a = Fixtures.snapshot("decision")
    val b = a.copy(updatedAt = a.updatedAt + 60_000)
    assertEquals(of("decision", s = a).signature, of("decision", s = b).signature)
    assertNotEquals(of("decision").signature, of("normal").signature)
    assertEquals(setOf("srv-gtr9|agent-paseo-patch", "srv-mac-air|agent-small-jobs"), of("decision").decisionKeys)
  }
}
