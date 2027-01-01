package sh.paseo.livestatus

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class StatusStoreTest {
  private val ctx = InstrumentationRegistry.getInstrumentation().targetContext

  private fun snapshotJson(decision: Int, updatedAt: Long) =
    """{"v":1,"updatedAt":$updatedAt,"hosts":{"total":1,"online":1},"counts":{"decision":$decision,"review":0,"running":0},""" +
      """"items":[{"serverId":"s","agentId":"a$decision","group":"decision","kind":"question","title":"t","project":"p","detail":"질문: x","host":"h","since":1}]}"""

  @Test fun savesAndRereadsFromPreferences() {
    StatusStore.debugRelease(ctx)
    val json = snapshotJson(decision = 3, updatedAt = 1_000)
    StatusStore.update(ctx, json)
    assertEquals(3, StatusStore.current(ctx).counts.decision)
    val stored = LiveStatusPrefs.sp(ctx).getString("snapshot.v1", null)
    assertEquals(StatusSnapshot.parse(json), StatusSnapshot.parse(stored!!))
    assertEquals(Freshness.LIVE, StatusStore.freshness(ctx))
  }

  @Test fun brokenJsonKeepsPreviousValue() {
    StatusStore.debugRelease(ctx)
    StatusStore.update(ctx, snapshotJson(decision = 4, updatedAt = 2_000))
    assertFalse(StatusStore.update(ctx, "{not json"))
    assertFalse(StatusStore.update(ctx, """{"v":2}"""))
    assertEquals(4, StatusStore.current(ctx).counts.decision)
    assertEquals(4, StatusSnapshot.parse(LiveStatusPrefs.sp(ctx).getString("snapshot.v1", null)!!)!!.counts.decision)
  }

  @Test fun holdIgnoresJsUpdates() {
    StatusStore.debugRelease(ctx)
    assertTrue(StatusStore.debugSet(ctx, snapshotJson(decision = 5, updatedAt = 3_000), ageMs = 0, hold = true))
    assertFalse(StatusStore.update(ctx, snapshotJson(decision = 6, updatedAt = 4_000)))
    assertEquals(5, StatusStore.current(ctx).counts.decision)
    StatusStore.debugRelease(ctx)
    assertTrue(StatusStore.update(ctx, snapshotJson(decision = 6, updatedAt = 4_000)))
  }
}
