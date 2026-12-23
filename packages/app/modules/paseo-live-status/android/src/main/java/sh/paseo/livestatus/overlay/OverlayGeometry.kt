package sh.paseo.livestatus.overlay

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** 화면 px 크기와 시스템 바·컷아웃 inset. */
data class Bounds(val w: Int, val h: Int, val top: Int, val bottom: Int, val left: Int, val right: Int)

enum class Edge { LEFT, RIGHT }

data class Rect4(val left: Int, val top: Int, val right: Int, val bottom: Int) {
  val width: Int get() = right - left
  val height: Int get() = bottom - top
}

/** 알약 위치·스냅·패널 위치 계산. Android 의존 없음(JVM 테스트 대상). */
object OverlayGeometry {
  fun bucket(smallestWidthDp: Int, landscape: Boolean): String =
    (if (smallestWidthDp >= 600) "large" else "compact") + (if (landscape) "-land" else "-port")

  /** 알약 창 top 의 허용 범위. 화면이 창보다 작아도 뒤집히지 않는다(first <= last). */
  fun yRange(b: Bounds, windowH: Int, margin: Int): IntRange {
    val lo = b.top + margin
    val hi = b.h - b.bottom - windowH - margin
    return lo..max(lo, hi)
  }

  fun clampY(y: Int, b: Bounds, windowH: Int, margin: Int): Int {
    val r = yRange(b, windowH, margin)
    return y.coerceIn(r.first, r.last)
  }

  fun yFromFrac(frac: Float, b: Bounds, windowH: Int, margin: Int): Int {
    val r = yRange(b, windowH, margin)
    return r.first + ((r.last - r.first) * frac.coerceIn(0f, 1f)).roundToInt()
  }

  fun fracFromY(y: Int, b: Bounds, windowH: Int, margin: Int): Float {
    val r = yRange(b, windowH, margin)
    if (r.last == r.first) return 0f
    return ((y.coerceIn(r.first, r.last) - r.first).toFloat() / (r.last - r.first)).coerceIn(0f, 1f)
  }

  /** 중심이 화면 폭 절반보다 왼쪽이면 LEFT. 정확히 절반이면 RIGHT. */
  fun snapEdge(centerX: Int, b: Bounds): Edge = if (centerX * 2 < b.w) Edge.LEFT else Edge.RIGHT

  fun isTap(dx: Float, dy: Float, slop: Int, heldMs: Long, longPressMs: Long): Boolean =
    abs(dx) <= slop && abs(dy) <= slop && heldMs < longPressMs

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
