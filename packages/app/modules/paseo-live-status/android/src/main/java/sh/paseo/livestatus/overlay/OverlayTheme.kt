package sh.paseo.livestatus.overlay

import android.content.Context
import sh.paseo.livestatus.R

/**
 * 오버레이 색·치수. 색은 알림·위젯과 같은 리소스 팔레트(livestatus_colors.xml, values-night)에서 읽는다.
 * 매번 읽으므로 시스템 다크·라이트 전환이 다음 그리기부터 적용된다.
 */
internal class OverlayTheme(private val ctx: Context) {
  val density = ctx.resources.displayMetrics.density
  fun dp(v: Float): Float = v * density
  fun dpi(v: Float): Int = (v * density + 0.5f).toInt()

  val decide get() = ctx.getColor(R.color.livestatus_decide)
  val review get() = ctx.getColor(R.color.livestatus_review)
  val error get() = ctx.getColor(R.color.livestatus_error)
  val running get() = ctx.getColor(R.color.livestatus_running)
  val decideText get() = ctx.getColor(R.color.livestatus_decide_text)
  val reviewText get() = ctx.getColor(R.color.livestatus_review_text)
  val errorText get() = ctx.getColor(R.color.livestatus_error_text)
  val ink get() = ctx.getColor(R.color.livestatus_ink)
  val muted get() = ctx.getColor(R.color.livestatus_muted)
  val dim get() = ctx.getColor(R.color.livestatus_dim)
  val onMark get() = ctx.getColor(R.color.livestatus_on_mark)
  val panel get() = ctx.getColor(R.color.livestatus_panel_solid)
  val panel2 get() = ctx.getColor(R.color.livestatus_panel2)
  val line get() = ctx.getColor(R.color.livestatus_line)
  /** 눌림 물결. 다크·라이트 바탕에서 모두 보이게 글자색의 16%. */
  val ripple get() = ink and 0x00FFFFFF or (40 shl 24)

  companion object {
    /** 알약 둘레 창 여백(광채가 그려지고 터치도 받는다). */
    const val WINDOW_MARGIN_DP = 10f
    const val EDGE_GAP_DP = 8f
    const val MAX_WIDTH_DP = 300f
    const val MAX_WIDTH_FRAC = 0.72f
    /** 가장자리에서 잠깐 나올 때의 최대 폭. 쓰던 화면을 덜 가리게 더 좁다. */
    const val REVEAL_WIDTH_DP = 240f
    const val PULSE_FRAME_MS = 83L
    const val PULSE_PERIOD_MS = 1000.0
    const val PULSE_BURST_MS = 30_000L
  }
}
