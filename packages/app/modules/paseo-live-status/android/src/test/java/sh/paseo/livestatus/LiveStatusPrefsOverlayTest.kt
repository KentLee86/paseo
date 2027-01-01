package sh.paseo.livestatus

import io.github.kentlee86.floatingoverlay.core.OverlayEdge
import io.github.kentlee86.floatingoverlay.core.OverlayState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveStatusPrefsOverlayTest {
  private val sp = LiveStatusPrefsPushTest.FakePrefs()

  @Test fun readsPositionSavedByEdgeOnlyVersion() {
    assertNull(LiveStatusPrefs.readPos(sp, "compact-port"))
    sp.map["pos.compact-port.edge"] = "left"
    sp.map["pos.compact-port.y"] = 0.7f
    assertEquals(0f to 0.7f, LiveStatusPrefs.readPos(sp, "compact-port"))
    assertEquals(OverlayState(0f, 0.7f, null), LiveStatusPrefs.readOverlayState(sp, "compact-port"))
    sp.map["pos.compact-port.edge"] = "right"
    assertEquals(1f to 0.7f, LiveStatusPrefs.readPos(sp, "compact-port"))
  }

  @Test fun freePositionReplacesEdge() {
    sp.map["pos.compact-port.edge"] = "left"
    LiveStatusPrefs.writePos(sp, "compact-port", 0.42f, 0.1f)
    assertEquals(0.42f to 0.1f, LiveStatusPrefs.readPos(sp, "compact-port"))
    assertFalse(sp.contains("pos.compact-port.edge"))
    assertNull(LiveStatusPrefs.readPos(sp, "large-port"))
  }

  @Test fun overlayStatePersistsStashedEdgeAndClearsOnUnstash() {
    LiveStatusPrefs.writeOverlayState(sp, "compact-port", OverlayState(1f, 0.45f, OverlayEdge.RIGHT))
    assertEquals(OverlayState(1f, 0.45f, OverlayEdge.RIGHT), LiveStatusPrefs.readOverlayState(sp, "compact-port"))
    LiveStatusPrefs.writeOverlayState(sp, "compact-port", OverlayState(0.5f, 0.45f, null))
    assertEquals(OverlayState(0.5f, 0.45f, null), LiveStatusPrefs.readOverlayState(sp, "compact-port"))
    assertFalse(sp.contains("pos.compact-port.stash"))
  }

  @Test fun stashStyleDefaultsToPeekAndIgnoresInvalidValues() {
    assertEquals("peek", LiveStatusPrefs.read(sp).overlayStashStyle)
    LiveStatusPrefs.write(sp, mapOf("overlayStashStyle" to "handle"))
    assertEquals("handle", LiveStatusPrefs.read(sp).overlayStashStyle)
    LiveStatusPrefs.write(sp, mapOf("overlayStashStyle" to "invalid"))
    assertEquals("handle", LiveStatusPrefs.read(sp).overlayStashStyle)
    LiveStatusPrefs.write(sp, mapOf("overlayStashStyle" to "peek"))
    assertEquals("peek", LiveStatusPrefs.read(sp).overlayStashStyle)
  }

  @Test fun opacityDefaultsToOpaqueAndIsLimited() {
    assertEquals(100, LiveStatusPrefs.read(sp).overlayOpacity)
    LiveStatusPrefs.write(sp, mapOf("overlayOpacity" to 50.0)) // JS 숫자
    assertEquals(50, LiveStatusPrefs.read(sp).overlayOpacity)
    LiveStatusPrefs.write(sp, mapOf("overlayOpacity" to 0.0)) // 안 보이는 창은 만들지 않는다
    assertEquals(20, LiveStatusPrefs.read(sp).overlayOpacity)
    LiveStatusPrefs.write(sp, mapOf("overlayOpacity" to "80", "overlay" to false))
    assertEquals(20, LiveStatusPrefs.read(sp).overlayOpacity)
    assertFalse(LiveStatusPrefs.read(sp).overlay)
  }

  @Test fun revealDefaultsToAllForFiveSecondsAndIsLimited() {
    assertEquals("all", LiveStatusPrefs.read(sp).overlayReveal)
    assertEquals(5, LiveStatusPrefs.read(sp).overlayRevealSeconds)
    LiveStatusPrefs.write(sp, mapOf("overlayReveal" to "off", "overlayRevealSeconds" to 10.0)) // JS 숫자
    assertEquals("off", LiveStatusPrefs.read(sp).overlayReveal)
    assertEquals(10, LiveStatusPrefs.read(sp).overlayRevealSeconds)
    LiveStatusPrefs.write(sp, mapOf("overlayReveal" to "sometimes", "overlayRevealSeconds" to 0.0))
    assertEquals("off", LiveStatusPrefs.read(sp).overlayReveal)
    assertEquals(1, LiveStatusPrefs.read(sp).overlayRevealSeconds) // 0초면 나오자마자 들어간다
  }

  @Test fun lockPrefsNotificationStyleDefaultsValidatesAndFallsBack() {
    assertEquals(LockPrefs(detailFull = true, promote = "active", notificationStyle = "picker"), LiveStatusPrefs.lock(sp))
    assertTrue(LiveStatusPrefs.setLock(sp, "notificationStyle", "live_update"))
    assertEquals("live_update", LiveStatusPrefs.lock(sp).notificationStyle)

    // 잘못된 값이나 알 수 없는 키는 거부하고 기존 저장값을 보존한다.
    val snapshotBefore = HashMap(sp.map)
    assertFalse(LiveStatusPrefs.setLock(sp, "notificationStyle", "group"))
    assertFalse(LiveStatusPrefs.setLock(sp, "notificationStyle", ""))
    assertFalse(LiveStatusPrefs.setLock(sp, "notificationStyle", "LIVE_UPDATE"))
    assertFalse(LiveStatusPrefs.setLock(sp, "unknownKey", "picker"))
    assertEquals(snapshotBefore, sp.map)
    assertEquals("live_update", LiveStatusPrefs.lock(sp).notificationStyle)

    // 저장소가 손상된 값이면 기본값 picker 로 안전하게 되돌아간다.
    sp.map["notificationStyle"] = "broken"
    assertEquals("picker", LiveStatusPrefs.lock(sp).notificationStyle)

    assertTrue(LiveStatusPrefs.setLock(sp, "lockDetail", "counts"))
    assertFalse(LiveStatusPrefs.lock(sp).detailFull)
    assertFalse(LiveStatusPrefs.setLock(sp, "lockDetail", "invalid"))
    assertFalse(LiveStatusPrefs.lock(sp).detailFull)
  }
}
