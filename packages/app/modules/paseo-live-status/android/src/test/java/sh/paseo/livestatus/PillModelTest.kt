package sh.paseo.livestatus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import sh.paseo.livestatus.overlay.PillMode
import sh.paseo.livestatus.overlay.PillStrings
import sh.paseo.livestatus.overlay.ageLabel
import sh.paseo.livestatus.overlay.pillModel

class PillModelTest {
  private val s = PillStrings.KO

  @Test fun fourModes() {
    assertEquals(PillMode.NORMAL, pillModel(Fixtures.snapshot("normal"), Freshness.LIVE, 0, s).mode)
    assertEquals(PillMode.CLEAR, pillModel(Fixtures.snapshot("clear"), Freshness.LIVE, 0, s).mode)
    assertEquals(PillMode.CLEAR, pillModel(Fixtures.snapshot("empty"), Freshness.REFRESHING, 0, s).mode)
    val d = pillModel(Fixtures.snapshot("decision"), Freshness.LIVE, 0, s)
    assertEquals(PillMode.DECISION, d.mode)
    assertEquals("권한 요청 · paseo-patch", d.headline)
    assertEquals("srv-gtr9|agent-paseo-patch", d.topDecisionKey)
  }

  @Test fun staleWinsOverDecision() {
    val m = pillModel(Fixtures.snapshot("decision"), Freshness.STALE, 12 * 60_000L, s)
    assertEquals(PillMode.STALE, m.mode)
    assertEquals("12분", m.tail)
    val n = pillModel(Fixtures.snapshot("decision"), Freshness.NO_SOURCE, 0, s)
    assertEquals(PillMode.STALE, n.mode)
    assertEquals("열기", n.tail)
    assertNull(pillModel(Fixtures.snapshot("normal"), Freshness.STALE, 30_000L, s).tail)
  }

  @Test fun ageLabels() {
    val now = 10_000_000_000L
    assertEquals("방금", ageLabel(now - 30_000, now, true, s))
    assertEquals("5분 전", ageLabel(now - 5 * 60_000, now, true, s))
    assertEquals("2시간", ageLabel(now - 130 * 60_000, now, false, s))
    assertEquals("3일 전", ageLabel(now - 3L * 24 * 3_600_000, now, true, s))
  }
}
