package sh.paseo.livestatus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.paseo.livestatus.overlay.Bounds
import sh.paseo.livestatus.overlay.Edge
import sh.paseo.livestatus.overlay.OverlayGeometry

class OverlayGeometryTest {
  private val phone = Bounds(w = 1080, h = 2400, top = 63, bottom = 63, left = 0, right = 0)

  @Test fun clampsYIntoRange() {
    val r = OverlayGeometry.yRange(phone, windowH = 140, margin = 21)
    assertEquals(84, r.first)
    assertEquals(2400 - 63 - 140 - 21, r.last)
    assertEquals(r.first, OverlayGeometry.clampY(-500, phone, 140, 21))
    assertEquals(r.last, OverlayGeometry.clampY(99_999, phone, 140, 21))
  }

  @Test fun rangeDoesNotInvertOnTinyScreen() {
    val tiny = Bounds(200, 100, 30, 30, 0, 0)
    val r = OverlayGeometry.yRange(tiny, windowH = 140, margin = 21)
    assertTrue(r.first <= r.last)
    assertEquals(0f, OverlayGeometry.fracFromY(10, tiny, 140, 21))
  }

  @Test fun exactHalfIsRightSide() {
    assertEquals(Edge.RIGHT, OverlayGeometry.sideOf(540, phone))
    assertEquals(Edge.LEFT, OverlayGeometry.sideOf(539, phone))
  }

  @Test fun pillStaysWhereItIsDropped() {
    for (x in listOf(0, 137, 400, 541, 780)) {
      val frac = OverlayGeometry.fracFromX(x, phone, windowW = 300)
      assertEquals(x, OverlayGeometry.xFromFrac(frac, phone, 300))
    }
  }

  @Test fun clampsXInsideSideInsets() {
    val land = Bounds(w = 2400, h = 1080, top = 0, bottom = 63, left = 90, right = 40)
    assertEquals(90, OverlayGeometry.clampX(-500, land, 300))
    assertEquals(2400 - 40 - 300, OverlayGeometry.clampX(99_999, land, 300))
    assertEquals(0, OverlayGeometry.clampX(50, Bounds(200, 400, 0, 0, 0, 0), 300)) // 화면보다 넓은 알약
    assertEquals(0f, OverlayGeometry.fracFromX(50, Bounds(200, 400, 0, 0, 0, 0), 300))
  }

  @Test fun widerPillNeverLeavesTheScreen() {
    for (frac in listOf(0f, 0.25f, 0.5f, 0.9f, 1f)) for (w in listOf(150, 400, 800)) {
      val x = OverlayGeometry.xFromFrac(frac, phone, w)
      assertTrue("$frac/$w", x >= 0 && x + w <= phone.w)
    }
    assertEquals(phone.w - 800, OverlayGeometry.xFromFrac(1f, phone, 800)) // 오른쪽 끝에 둔 것은 끝에 붙어 있다
  }

  @Test fun fracRoundTrips() {
    for (frac in listOf(0f, 0.3f, 0.5f, 1f)) {
      val y = OverlayGeometry.yFromFrac(frac, phone, 140, 21)
      assertEquals(frac, OverlayGeometry.fracFromY(y, phone, 140, 21), 0.001f)
    }
  }

  @Test fun tapNeedsSmallMoveAndShortPress() {
    assertTrue(OverlayGeometry.isTap(3f, -2f, slop = 8, heldMs = 120, longPressMs = 400))
    assertTrue(!OverlayGeometry.isTap(30f, 0f, slop = 8, heldMs = 120, longPressMs = 400))
    assertTrue(!OverlayGeometry.isTap(0f, 0f, slop = 8, heldMs = 500, longPressMs = 400))
  }

  @Test fun panelStaysOnScreen() {
    for (pillTop in listOf(-200, 0, 700, 2300, 5000)) {
      for (contentH in listOf(10, 800, 99_999)) {
        val r = OverlayGeometry.panelRect(phone, pillTop, Edge.RIGHT, 2.625f, 411, contentH)
        assertTrue("$pillTop/$contentH $r", r.left >= 0 && r.right <= phone.w)
        assertTrue("$pillTop/$contentH $r", r.top >= phone.top && r.bottom <= phone.h - phone.bottom)
        assertTrue(r.height >= (240 * 2.625f).toInt() - 1)
      }
    }
    val wide = Bounds(2208, 1768, 50, 50, 0, 0)
    val r = OverlayGeometry.panelRect(wide, 500, Edge.LEFT, 2f, 673, 600)
    assertEquals(24, r.left)
  }

  @Test fun statusTextKeepsItsWidthBeforeProject() {
    assertEquals(120, OverlayGeometry.placeMaxWidth(free = 200, detailWidth = 80))
    assertEquals(60, OverlayGeometry.placeMaxWidth(free = 200, detailWidth = 190)) // 긴 상태 글: 30% 는 남긴다
    assertEquals(0, OverlayGeometry.placeMaxWidth(free = -10, detailWidth = 50))
  }

  @Test fun bucketNames() {
    assertEquals("compact-port", OverlayGeometry.bucket(411, false))
    assertEquals("large-land", OverlayGeometry.bucket(673, true))
  }
}
