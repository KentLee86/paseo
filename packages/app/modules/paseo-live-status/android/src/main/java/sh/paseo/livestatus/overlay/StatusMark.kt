package sh.paseo.livestatus.overlay

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import sh.paseo.livestatus.Group
import sh.paseo.livestatus.StatusItem

/** 채팅 상태 표시. 뜻·색·모양을 Paseo 사이드바(`WorkspaceStatusIndicator`)와 같게 둔다. */
internal enum class Mark {
  /** 호박색 원 + "!" (needs_input). */
  DECISION,
  /** 빨간 점(failed). */
  ERROR,
  /** 녹색 점(attention). */
  REVIEW,
  /** 파란 점 + 고리(running). 앱과 달리 돌지 않는다(오버레이가 계속 다시 그리지 않게). */
  RUNNING,
  /** 파란 점선 고리(waiting). */
  WAITING;

  companion object {
    fun of(item: StatusItem): Mark = when {
      item.group == Group.DECISION -> DECISION
      item.kind == "error" -> ERROR
      item.group == Group.REVIEW -> REVIEW
      item.kind == "waiting" -> WAITING
      else -> RUNNING
    }
  }
}

/** 표시를 그린다. 치수(dp)는 앱의 status-indicator-geometry.ts·status-ring/geometry.ts 값이고 [scale] 로 키운다. */
internal class StatusMarkPainter(private val t: OverlayTheme) {
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val r = RectF()

  /** [alpha] 0..1. [tint] 을 주면 상태 색 대신 쓴다. */
  fun draw(canvas: Canvas, mark: Mark, cx: Float, cy: Float, scale: Float, alpha: Float = 1f, tint: Int? = null) {
    val u = t.dp(scale)
    val color = tint ?: when (mark) {
      Mark.DECISION -> t.decide
      Mark.ERROR -> t.error
      Mark.REVIEW -> t.review
      Mark.RUNNING, Mark.WAITING -> t.running
    }
    fill.color = withAlpha(color, alpha)
    when (mark) {
      Mark.ERROR, Mark.REVIEW -> canvas.drawCircle(cx, cy, DOT / 2 * u, fill)
      Mark.DECISION -> {
        canvas.drawCircle(cx, cy, ALERT_DISC / 2 * u, fill)
        fill.color = withAlpha(t.onMark, alpha)
        stroke.color = fill.color
        stroke.strokeCap = Paint.Cap.ROUND
        stroke.strokeWidth = 1.1f * u
        canvas.drawLine(cx, cy - 2.2f * u, cx, cy + 0.3f * u, stroke)
        canvas.drawCircle(cx, cy + 2.3f * u, 0.7f * u, fill)
      }
      Mark.RUNNING -> {
        canvas.drawCircle(cx, cy, DOT / 2 * u, fill)
        ring(cx, cy, (RING - STROKE) / 2 * u, u)
        stroke.color = withAlpha(color, alpha * TRACK_OPACITY)
        canvas.drawOval(r, stroke)
        stroke.color = withAlpha(color, alpha * HEAD_OPACITY)
        canvas.drawArc(r, -135f, 90f, false, stroke)
      }
      Mark.WAITING -> {
        ring(cx, cy, (WAITING_RING - STROKE) / 2 * u, u)
        stroke.color = withAlpha(color, alpha)
        val sweep = 360f / DASHES / 2
        for (i in 0 until DASHES) canvas.drawArc(r, -90f - sweep / 2 + i * 2 * sweep, sweep, false, stroke)
      }
    }
  }

  private fun ring(cx: Float, cy: Float, radius: Float, u: Float) {
    stroke.strokeCap = Paint.Cap.BUTT
    stroke.strokeWidth = STROKE * u
    r.set(cx - radius, cy - radius, cx + radius, cy + radius)
  }

  private fun withAlpha(c: Int, a: Float) =
    Color.argb((Color.alpha(c) * a.coerceIn(0f, 1f)).toInt(), Color.red(c), Color.green(c), Color.blue(c))

  companion object {
    /** 가장 큰 표시(실행 고리)의 지름. 자리 폭을 잡을 때 쓴다. */
    const val RING = 12f
    private const val DOT = 6f
    private const val ALERT_DISC = 9f
    private const val WAITING_RING = 10f
    private const val STROKE = 1.5f
    private const val DASHES = 8
    private const val TRACK_OPACITY = 0.3f
    private const val HEAD_OPACITY = 0.9f
  }
}

/** 표시 하나짜리 뷰. */
internal class StatusMarkView(c: Context, t: OverlayTheme, private val scale: Float) : View(c) {
  private val painter = StatusMarkPainter(t)
  var mark = Mark.RUNNING
    set(value) { field = value; invalidate() }

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  override fun onDraw(canvas: Canvas) = painter.draw(canvas, mark, width / 2f, height / 2f, scale)
}
