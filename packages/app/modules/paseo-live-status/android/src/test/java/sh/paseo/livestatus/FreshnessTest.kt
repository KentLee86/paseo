package sh.paseo.livestatus

import org.junit.Assert.assertEquals
import org.junit.Test

class FreshnessTest {
  private val up = HostsSummary(3, 3)
  private val base = 1_000_000L

  @Test fun liveWithin150s() = assertEquals(Freshness.LIVE, FreshnessRule.of(base + 149_000, base, 0, up))
  @Test fun staleAfter151s() = assertEquals(Freshness.STALE, FreshnessRule.of(base + 151_000, base, 0, up))
  @Test fun noSourceWhenNeverHeard() = assertEquals(Freshness.NO_SOURCE, FreshnessRule.of(base, 0, 0, up))
  @Test fun refreshingRightAfterWake() =
    assertEquals(Freshness.REFRESHING, FreshnessRule.of(base + 400_000, base, base + 397_000, up))
  @Test fun allHostsOfflineIsStale() =
    assertEquals(Freshness.STALE, FreshnessRule.of(base + 1_000, base, 0, HostsSummary(3, 0)))
  @Test fun noHostsConfiguredIsLive() =
    assertEquals(Freshness.LIVE, FreshnessRule.of(base + 1_000, base, 0, HostsSummary(0, 0)))
  @Test fun nextTransitionIsStaleDeadline() =
    assertEquals(base + 150_001, FreshnessRule.nextTransitionAt(base + 10, base, 0, up))
}
