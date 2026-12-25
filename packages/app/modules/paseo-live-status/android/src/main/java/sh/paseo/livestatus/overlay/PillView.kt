package sh.paseo.livestatus.overlay

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.TextPaint
import android.text.TextUtils
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min

/** 알약 하나를 onDraw 로 전부 그린다. 창 여백([OverlayTheme.WINDOW_MARGIN_DP])까지가 이 뷰의 크기다. */
@SuppressLint("ViewConstructor")
internal class PillView(ctx: Context, private val t: OverlayTheme) : View(ctx) {
  private sealed class Seg(val w: Float) {
    /** 끊김 표시(회색 점). */
    class Dot(val color: Int, val size: Float) : Seg(size)
    class Status(val mark: Mark, val tint: Int?, w: Float) : Seg(w)
    class Text(val text: String, val paint: TextPaint, w: Float) : Seg(w)
    class Divider(val color: Int, w: Float) : Seg(w)
    class Gap(w: Float) : Seg(w)
  }

  var model: PillModel? = null
    private set
  var maxPillWidthPx: Int = t.dpi(OverlayTheme.MAX_WIDTH_DP)
  /** 0..1. 정지 모양은 0.5. */
  var pulse: Float = 0.5f
    private set
  val pulsing: Boolean get() = pulseStartedAt != 0L

  private val margin = t.dp(OverlayTheme.WINDOW_MARGIN_DP)
  private val segs = ArrayList<Seg>()
  private var pillW = 0f
  private var pillH = 0f
  private var padH = 0f
  private var bgAlpha = 0.94f
  private var contentAlpha = 1f

  private val bold = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
  private fun textPaint(sizeDp: Float, color: Int) = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
    textSize = t.dp(sizeDp); typeface = bold; this.color = color
  }
  private val bg = Paint(Paint.ANTI_ALIAS_FLAG)
  private val border = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val glow = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val marks = StatusMarkPainter(t)
  private val rect = RectF()

  private val handler = Handler(Looper.getMainLooper())
  private var pulseStartedAt = 0L
  private val tick = object : Runnable {
    override fun run() {
      val elapsed = SystemClock.uptimeMillis() - pulseStartedAt
      if (elapsed >= OverlayTheme.PULSE_BURST_MS) { stopPulse(); return }
      pulse = (0.5 - 0.5 * cos(2 * PI * elapsed / OverlayTheme.PULSE_PERIOD_MS)).toFloat()
      invalidate()
      handler.postDelayed(this, OverlayTheme.PULSE_FRAME_MS)
    }
  }

  init {
    // setShadowLayer 광채는 하드웨어 가속 캔버스에서 API 28+ 부터 도형에도 그려진다.
    isClickable = true
    isFocusable = false
  }

  /** 내용이 바뀌면 true(창 크기 갱신 필요 여부 판단용). */
  fun bind(m: PillModel): Boolean {
    val changed = m != model
    model = m
    contentDescription = m.description
    rebuild()
    requestLayout()
    invalidate()
    return changed
  }

  fun startPulse() {
    if (model?.mode != PillMode.DECISION) return
    handler.removeCallbacks(tick)
    pulseStartedAt = SystemClock.uptimeMillis()
    handler.post(tick)
  }

  fun stopPulse() {
    handler.removeCallbacks(tick)
    pulseStartedAt = 0L
    pulse = 0.5f
    invalidate()
  }

  private fun rebuild() {
    val m = model ?: return
    segs.clear()
    val gapChip = t.dp(if (m.mode == PillMode.DECISION) 8f else 12f)
    val gapDot = t.dp(5f)
    fun num(n: Int, sizeDp: Float, color: Int): Seg.Text {
      val p = textPaint(sizeDp, color)
      val s = n.toString()
      return Seg.Text(s, p, p.measureText(s))
    }
    fun chip(mark: Mark, n: Int, numColor: Int, sizeDp: Float, tint: Int? = null) {
      if (segs.isNotEmpty()) segs += Seg.Gap(gapChip)
      segs += Seg.Status(mark, tint, t.dp(MARK_WIDTH.getValue(mark) * MARK_SCALE)); segs += Seg.Gap(gapDot); segs += num(n, sizeDp, numColor)
    }
    fun divider() { segs += Seg.Gap(t.dp(8f)); segs += Seg.Divider(t.line, t.dp(1f)); segs += Seg.Gap(t.dp(8f)) }

    when (m.mode) {
      PillMode.DECISION -> {
        pillH = t.dp(40f); padH = t.dp(14f); bgAlpha = 0.96f; contentAlpha = 1f
        chip(Mark.DECISION, m.decision, t.decideText, 14f)
        val tail = ArrayList<Seg>()
        val saved = ArrayList(segs); segs.clear()
        if (m.review > 0) chip(Mark.REVIEW, m.review, t.ink, 13f)
        if (m.running > 0) chip(Mark.RUNNING, m.running, t.muted, 13f)
        tail += segs; segs.clear(); segs += saved
        val head = m.headline
        if (!head.isNullOrBlank()) {
          val hp = textPaint(13f, t.ink)
          val fixed = segs.sumOf { it.w.toDouble() }.toFloat() + t.dp(17f) +
            (if (tail.isNotEmpty()) t.dp(17f) + tail.sumOf { it.w.toDouble() }.toFloat() else 0f)
          val avail = maxPillWidthPx - 2 * padH - fixed
          if (avail > t.dp(24f)) {
            val text = TextUtils.ellipsize(head, hp, avail, TextUtils.TruncateAt.END).toString()
            divider(); segs += Seg.Text(text, hp, hp.measureText(text))
          }
        }
        if (tail.isNotEmpty()) { divider(); segs += tail }
      }
      PillMode.NORMAL -> {
        pillH = t.dp(38f); padH = t.dp(14f); bgAlpha = 0.94f; contentAlpha = 1f
        chip(Mark.REVIEW, m.review, t.ink, 14f)
        if (m.running > 0) chip(Mark.RUNNING, m.running, t.muted, 14f)
      }
      PillMode.CLEAR -> {
        pillH = t.dp(36f); padH = t.dp(12f); bgAlpha = 0.80f; contentAlpha = 0.85f
        chip(Mark.RUNNING, m.running, t.muted, 14f, tint = if (m.running == 0) t.dim else null)
      }
      PillMode.STALE -> {
        pillH = t.dp(36f); padH = t.dp(12f); bgAlpha = 0.80f; contentAlpha = 0.85f
        segs += Seg.Dot(t.dim, t.dp(8f))
        val counts = listOf(m.decision, m.review, m.running)
        segs += Seg.Gap(gapDot)
        val p = textPaint(14f, t.muted)
        val s = counts.joinToString("·")
        segs += Seg.Text(s, p, p.measureText(s))
        m.tail?.let { tail ->
          val tp = textPaint(13f, t.dim)
          segs += Seg.Gap(t.dp(8f)); segs += Seg.Text(tail, tp, tp.measureText(tail))
        }
      }
    }
    pillW = min(maxPillWidthPx.toFloat(), max(pillH, 2 * padH + segs.sumOf { it.w.toDouble() }.toFloat()))
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension((pillW + 2 * margin + 0.5f).toInt(), (pillH + 2 * margin + 0.5f).toInt())
  }

  /** 좌우 끝에 둔 알약을 끌 때 뒤로 가기 제스처가 먼저 잡지 않게 한다. */
  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    super.onLayout(changed, l, t, r, b)
    if (Build.VERSION.SDK_INT >= 29) systemGestureExclusionRects = listOf(Rect(0, 0, r - l, b - t))
  }

  /** 화면 좌표의 알약(여백 제외) 경계. dump 용. */
  fun pillFrame(): IntArray {
    val loc = IntArray(2)
    getLocationOnScreen(loc)
    val l = loc[0] + margin.toInt()
    val tp = loc[1] + margin.toInt()
    return intArrayOf(l, tp, l + pillW.toInt(), tp + pillH.toInt())
  }

  override fun onDraw(canvas: Canvas) {
    val m = model ?: return
    rect.set(margin, margin, margin + pillW, margin + pillH)
    val r = pillH / 2
    if (m.mode == PillMode.DECISION) {
      val p = pulse
      // 맥동은 굵기와 광채로만 한다. 색을 붉게 옮기면 Paseo 의 "실패" 색과 섞인다.
      glow.strokeWidth = t.dp(2f + p)
      glow.color = t.decide
      glow.setShadowLayer(t.dp(4f + 6f * p), 0f, 0f, withAlpha(t.decide, 0.35f + 0.4f * p))
      canvas.drawRoundRect(rect, r, r, glow)
    }
    bg.color = withAlpha(t.panel, bgAlpha)
    canvas.drawRoundRect(rect, r, r, bg)
    if (m.mode == PillMode.DECISION) {
      border.strokeWidth = t.dp(2f + pulse)
      border.color = t.decide
    } else {
      border.strokeWidth = t.dp(1f)
      border.color = t.line
    }
    val inset = border.strokeWidth / 2
    rect.inset(inset, inset)
    canvas.drawRoundRect(rect, r - inset, r - inset, border)

    val cy = margin + pillH / 2
    var x = margin + padH
    for (s in segs) {
      when (s) {
        is Seg.Dot -> { fill.color = withAlpha(s.color, contentAlpha); canvas.drawCircle(x + s.size / 2, cy, s.size / 2, fill) }
        is Seg.Status -> marks.draw(canvas, s.mark, x + s.w / 2, cy, MARK_SCALE, contentAlpha, s.tint)
        is Seg.Text -> {
          val base = s.paint.color
          s.paint.color = withAlpha(base, contentAlpha)
          val fm = s.paint.fontMetrics
          canvas.drawText(s.text, x, cy - (fm.ascent + fm.descent) / 2, s.paint)
          s.paint.color = base
        }
        is Seg.Divider -> { fill.color = s.color; canvas.drawRect(x, cy - t.dp(8f), x + s.w, cy + t.dp(8f), fill) }
        is Seg.Gap -> Unit
      }
      x += s.w
    }
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    info.className = Button::class.java.name
  }

  override fun onDetachedFromWindow() {
    stopPulse()
    super.onDetachedFromWindow()
  }

  private fun withAlpha(c: Int, a: Float) = Color.argb((Color.alpha(c) * a.coerceIn(0f, 1f)).toInt(), Color.red(c), Color.green(c), Color.blue(c))

  private companion object {
    const val MARK_SCALE = 1.2f
    /** 표시별 실제 폭(dp, 배율 전). 숫자와의 간격이 표시마다 같게 보이도록 한다. */
    val MARK_WIDTH = mapOf(Mark.DECISION to 9f, Mark.REVIEW to 6f, Mark.RUNNING to StatusMarkPainter.RING)
  }
}
