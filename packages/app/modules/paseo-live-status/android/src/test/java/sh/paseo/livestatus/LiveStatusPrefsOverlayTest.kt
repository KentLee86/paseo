package sh.paseo.livestatus

import io.github.kentlee86.floatingoverlay.core.OverlayEdge
import io.github.kentlee86.floatingoverlay.core.OverlayState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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
}
