package sh.paseo.livestatus.overlay

import android.content.Context
import sh.paseo.livestatus.R

/** 오버레이 색·치수. 색은 알림·위젯과 같은 리소스 팔레트(livestatus_colors.xml)에서 읽는다. */
internal class OverlayTheme(ctx: Context) {
  val density = ctx.resources.displayMetrics.density
  fun dp(v: Float): Float = v * density
  fun dpi(v: Float): Int = (v * density + 0.5f).toInt()

  val decide = ctx.getColor(R.color.livestatus_decide)
  val pulse = ctx.getColor(R.color.livestatus_pulse)
  val review = ctx.getColor(R.color.livestatus_review)
  val error = ctx.getColor(R.color.livestatus_error)
  val running = ctx.getColor(R.color.livestatus_running)
  val runningText = ctx.getColor(R.color.livestatus_running_text)
  val ink = ctx.getColor(R.color.livestatus_ink)
  val muted = ctx.getColor(R.color.livestatus_muted)
  val dim = ctx.getColor(R.color.livestatus_dim)
  val panel = ctx.getColor(R.color.livestatus_panel_solid)
  val panel2 = ctx.getColor(R.color.livestatus_panel2)
  val line = ctx.getColor(R.color.livestatus_line)

  companion object {
    /** 알약 둘레 창 여백(광채가 그려지고 터치도 받는다). */
    const val WINDOW_MARGIN_DP = 10f
    const val EDGE_GAP_DP = 8f
    const val MAX_WIDTH_DP = 300f
    const val MAX_WIDTH_FRAC = 0.72f
    const val PULSE_FRAME_MS = 83L
    const val PULSE_PERIOD_MS = 1000.0
    const val PULSE_BURST_MS = 30_000L
    const val SNAP_MS = 150L
  }
}
