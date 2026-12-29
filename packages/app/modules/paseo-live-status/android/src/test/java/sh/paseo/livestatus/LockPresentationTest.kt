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

  private fun of(name: String, f: Freshness = Freshness.LIVE, prefs: LockPrefs = full, s: StatusSnapshot = Fixtures.snapshot(name)) =
    LockPresentation.of(s, now, prefs, f, kst)

  @Test fun decisionFixture() {
    val p = of("decision")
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
    val g = of("clear")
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
    assertFalse(of("normal", prefs = LockPrefs(promote = "decision")).promote)
    assertTrue(of("decision", prefs = LockPrefs(promote = "decision")).promote)
    assertFalse(of("decision", prefs = LockPrefs(promote = "off")).promote)
  }

  @Test fun signatureIgnoresUpdatedAt() {
    val a = Fixtures.snapshot("decision")
    val b = a.copy(updatedAt = a.updatedAt + 60_000)
    assertEquals(of("decision", s = a).signature, of("decision", s = b).signature)
    assertNotEquals(of("decision").signature, of("normal").signature)
    assertEquals(setOf("srv-gtr9|agent-paseo-patch", "srv-mac-air|agent-small-jobs"), of("decision").decisionKeys)
  }
}
