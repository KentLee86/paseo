package sh.paseo.livestatus.overlay

import io.github.kentlee86.floatingoverlay.core.OverlayBounds
import io.github.kentlee86.floatingoverlay.core.OverlayEdge
import io.github.kentlee86.floatingoverlay.core.OverlayGeometry as SharedGeometry
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** 화면 px 크기와 시스템 바·컷아웃 inset. */
data class Bounds(val w: Int, val h: Int, val top: Int, val bottom: Int, val left: Int, val right: Int) {
  fun toOverlayBounds(): OverlayBounds = OverlayBounds(w, h, top, bottom, left, right)
}

enum class Edge {
  LEFT,
  RIGHT;

  fun toOverlayEdge(): OverlayEdge = if (this == LEFT) OverlayEdge.LEFT else OverlayEdge.RIGHT
}

data class Rect4(val left: Int, val top: Int, val right: Int, val bottom: Int) {
  val width: Int get() = right - left
  val height: Int get() = bottom - top
}

/** 알약 위치·패널 위치 계산. 공통 좌표 계산은 `android-floating-overlay` 에 위임한다. */
object OverlayGeometry {
  fun bucket(smallestWidthDp: Int, landscape: Boolean): String =
    SharedGeometry.bucket(smallestWidthDp, landscape)

  fun yRange(b: Bounds, windowH: Int, margin: Int): IntRange =
    SharedGeometry.yRange(b.toOverlayBounds(), windowH, margin)

  fun clampY(y: Int, b: Bounds, windowH: Int, margin: Int): Int =
    SharedGeometry.clampY(y, b.toOverlayBounds(), windowH, margin)

  fun yFromFrac(frac: Float, b: Bounds, windowH: Int, margin: Int): Int =
    SharedGeometry.yFromFrac(frac, b.toOverlayBounds(), windowH, margin)

  fun fracFromY(y: Int, b: Bounds, windowH: Int, margin: Int): Float =
    SharedGeometry.fracFromY(y, b.toOverlayBounds(), windowH, margin)

  fun xRange(b: Bounds, windowW: Int): IntRange =
    SharedGeometry.xRange(b.toOverlayBounds(), windowW)

  fun clampX(x: Int, b: Bounds, windowW: Int): Int =
    SharedGeometry.clampFreeX(x, b.toOverlayBounds(), windowW)

  fun xFromFrac(frac: Float, b: Bounds, windowW: Int): Int =
    SharedGeometry.xFromFrac(frac, b.toOverlayBounds(), windowW)

  fun fracFromX(x: Int, b: Bounds, windowW: Int): Float =
    SharedGeometry.fracFromX(x, b.toOverlayBounds(), windowW)

  fun sideOf(centerX: Int, b: Bounds): Edge =
    if (SharedGeometry.sideOf(centerX, b.toOverlayBounds()) == OverlayEdge.LEFT) Edge.LEFT else Edge.RIGHT

  fun isTap(dx: Float, dy: Float, slop: Int, heldMs: Long, longPressMs: Long): Boolean =
    SharedGeometry.isTap(dx, dy, slop, heldMs, longPressMs)

  /**
   * 행 둘째 줄에서 프로젝트 이름이 쓸 수 있는 최대 폭(px). [free] 는 상태 글과 프로젝트가 나눠 쓰는 폭이다.
   * 상태 글이 먼저 제 폭을 갖고, 길어도 프로젝트에 [free] 의 30% 는 남긴다.
   */
  fun placeMaxWidth(free: Int, detailWidth: Int): Int = max(free - detailWidth, (free * 0.3f).roundToInt()).coerceAtLeast(0)

  /**
   * 패널 창 안의 패널 rect. 폭 min(86%, 420dp), 높이 min(55%, 내용) 최소 240dp, 화면 안으로 자른다.
   * 큰 화면(sw>=600)은 알약이 있는 변에서 12dp, 아니면 가로 가운데. 위쪽은 알약 top − 46dp 기준.
   */
  fun panelRect(b: Bounds, pillTop: Int, edge: Edge, density: Float, smallestWidthDp: Int, contentH: Int): Rect4 {
    fun dp(v: Float) = (v * density).roundToInt()
    val usableW = max(1, b.w - b.left - b.right)
    val usableH = max(1, b.h - b.top - b.bottom - dp(16f))
    val w = min(min((b.w * 0.86f).roundToInt(), dp(420f)), usableW)
    val maxH = min((b.h * 0.55f).roundToInt(), usableH)
    val h = min(max(min(contentH, maxH), dp(240f)), usableH)
    val left = if (smallestWidthDp >= 600) {
      if (edge == Edge.LEFT) b.left + dp(12f) else b.w - b.right - dp(12f) - w
    } else {
      (b.w - w) / 2
    }.coerceIn(0, max(0, b.w - w))
    val loTop = b.top + dp(8f)
    val hiTop = max(loTop, b.h - b.bottom - h - dp(8f))
    val top = (pillTop - dp(46f)).coerceIn(loTop, hiTop)
    return Rect4(left, top, left + w, min(top + h, b.h))
  }
}
