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
    assertEquals("🟠 결정 2 · 🔵 리뷰 2 · 🟢 진행 3", p.title)
    assertEquals("권한 요청: adb install 실행 · paseo-patch", p.text)
    assertEquals("결정 2", p.chip)
    assertEquals(Accent.DECISION, p.accent)
    assertTrue(p.promote)
    assertEquals(Target("srv-gtr9", "agent-paseo-patch"), p.primary)
    assertEquals("small-jobs", p.secondary?.project)
    val lines = p.bigText!!.lines()
    assertEquals(6, lines.size)
    assertEquals("🟠 권한 요청: adb install 실행 · paseo-patch  05:51", lines[0])
    assertEquals("🔴 오류로 중단 · kicad-review  05:28", lines[3])
    assertEquals("🟢 테스트 실행 중 · formary", lines[4])
    assertEquals("외 2건", lines[5])
    assertEquals(1797799580000L, p.whenMs) // 결정 항목 since 최솟값
    assertNull(p.subText)
  }

  @Test fun reviewOnly() {
    val p = of("normal")
    assertEquals("🔵 리뷰 2 · 🟢 진행 3", p.title)
    assertEquals("리뷰 2", p.chip)
    assertEquals(Accent.REVIEW, p.accent)
    assertEquals(Target("srv-gtr9", "agent-codecad"), p.primary)
    assertEquals(now, p.whenMs)
  }

  @Test fun runningOnlyAndAllClear() {
    val g = of("clear")
    assertEquals("🟢 진행 3", g.title)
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
    assertEquals("🟠 결정 4 · 🔵 리뷰 10 · 🟢 진행 20", p.title)
    assertEquals(5, p.rows.size)
    p.rows.forEach { assertTrue(it.notifLine, it.notifLine.codePointCount(0, it.notifLine.length) <= 24 + 3 + 14) }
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
    assertEquals("🟠 결정 2 · 🔵 리뷰 2 · 🟢 진행 3", st.title)
    assertEquals(LockState.NORMAL, of("decision", Freshness.REFRESHING).state)
    val ns = of("decision", Freshness.NO_SOURCE)
    assertEquals("Paseo 연결 대기 중", ns.title)
    assertEquals("앱을 열면 진행 상황이 표시됩니다", ns.text)
    assertNull(ns.chip)
    assertNull(ns.primary)
    assertFalse(ns.promote)
    val partial = of("decision", s = Fixtures.snapshot("decision").copy(hosts = HostsSummary(3, 2)))
    assertEquals("연결 2/3", partial.subText)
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
