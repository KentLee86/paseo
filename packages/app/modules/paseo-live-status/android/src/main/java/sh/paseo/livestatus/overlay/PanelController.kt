package sh.paseo.livestatus.overlay

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.text.style.LocaleSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.BaseAdapter
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView
import java.io.PrintWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import sh.paseo.livestatus.Freshness
import sh.paseo.livestatus.Group
import sh.paseo.livestatus.LockPresentation
import sh.paseo.livestatus.StatusItem
import sh.paseo.livestatus.StatusSnapshot

/** 펼친 패널 창(전체 화면 스크림 + 패널). 열 때 만들고 닫으면 창을 뗀다. */
internal class PanelController(
  private val ctx: Context,
  private val wm: WindowManager,
  private val t: OverlayTheme,
  private val onItem: (StatusItem) -> Unit,
  private val onApp: () -> Unit,
  private val onClosed: () -> Unit,
) {
  private sealed class Row {
    data class Section(val group: String, val count: Int) : Row()
    data class Item(val item: StatusItem) : Row()
    data class Footer(val more: Int) : Row()
    object Empty : Row()
  }

  private val main = Handler(Looper.getMainLooper())
  private var root: PanelRoot? = null
  private var panel: LinearLayout? = null
  private var list: ListView? = null
  private var countsView: TextView? = null
  private var subtitle: TextView? = null
  private var rows: List<Row> = emptyList()
  private var snapshot: StatusSnapshot? = null
  private var freshness = Freshness.LIVE
  private var closing = false
  private var backCallback: Any? = null
  val visible: Boolean get() = root != null
  private val adapter = Adapter()
  private val rebindTick = object : Runnable {
    override fun run() {
      adapter.notifyDataSetChanged()
      main.postDelayed(this, 30_000L)
    }
  }

  private fun sp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, v, ctx.resources.displayMetrics)
  private val bold = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
  private fun animationsOn() = Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) != 0f

  fun expand(s: StatusSnapshot, f: Freshness, b: Bounds, pillFrame: IntArray, edge: Edge, swDp: Int) {
    if (root != null) return
    closing = false
    val r = PanelRoot(ctx)
    root = r
    r.setBackgroundColor(Color.argb(120, 0, 0, 0))
    if (Build.VERSION.SDK_INT >= 28) r.accessibilityPaneTitle = "Paseo 진행 상황"
    val p = buildPanel()
    panel = p
    bind(s, f)
    val rect = OverlayGeometry.panelRect(b, pillFrame[1], edge, t.density, swDp, contentHeight())
    r.addView(p, FrameLayout.LayoutParams(rect.width, rect.height).apply { leftMargin = rect.left; topMargin = rect.top })
    val lp = WindowManager.LayoutParams(
      WindowManager.LayoutParams.MATCH_PARENT,
      WindowManager.LayoutParams.MATCH_PARENT,
      WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
      WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
      PixelFormat.TRANSLUCENT,
    ).apply {
      gravity = Gravity.TOP or Gravity.LEFT
      title = "PaseoStatusPanel"
      softInputMode = WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN
      windowAnimations = 0
      // 패널 rect 는 화면 좌표로 계산한다. 기본값(시스템 바 inset 맞춤)이면 창이 상태 바 높이만큼 내려간다(API 34 VM 확인).
      if (Build.VERSION.SDK_INT >= 30) fitInsetsTypes = 0
      layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= 30) {
        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
      } else {
        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
    }
    wm.addView(r, lp)
    registerBack(r)
    registerHomeKey()
    main.postDelayed(rebindTick, 30_000L)
    // 알약 위치를 기준점으로 커진다.
    val pivotX = ((pillFrame[0] + pillFrame[2]) / 2 - rect.left).toFloat()
    val pivotY = ((pillFrame[1] + pillFrame[3]) / 2 - rect.top).toFloat()
    p.pivotX = pivotX
    p.pivotY = pivotY
    if (animationsOn()) {
      p.scaleX = 0.35f; p.scaleY = 0.35f; p.alpha = 0f; r.alpha = 0f
      p.animate().scaleX(1f).scaleY(1f).alpha(1f).setDuration(180).setInterpolator(DecelerateInterpolator()).start()
      r.animate().alpha(1f).setDuration(180).start()
    }
  }

  fun bind(s: StatusSnapshot, f: Freshness) {
    snapshot = s
    freshness = f
    if (panel == null) return
    rows = buildRows(s)
    countsView?.text = countsText(s)
    subtitle?.let { bindSubtitle(it, s, f) }
    adapter.notifyDataSetChanged()
  }

  fun collapse(animate: Boolean) {
    val r = root ?: return
    if (closing) return
    closing = true
    main.removeCallbacks(rebindTick)
    val p = panel
    fun remove() {
      unregisterBack(r)
      unregisterHomeKey()
      runCatching { wm.removeViewImmediate(r) }
      root = null; panel = null; list = null; countsView = null; subtitle = null
      closing = false
      onClosed()
    }
    if (animate && animationsOn() && p != null) {
      p.animate().scaleX(0.35f).scaleY(0.35f).alpha(0f).setDuration(140).start()
      r.animate().alpha(0f).setDuration(140).withEndAction { remove() }.start()
    } else {
      remove()
    }
  }

  // ---------- 뷰 ----------

  private fun buildPanel(): LinearLayout {
    val p = LinearLayout(ctx).apply {
      orientation = LinearLayout.VERTICAL
      background = GradientDrawable().apply {
        setColor(t.panel); cornerRadius = t.dp(22f); setStroke(t.dpi(1f), t.line)
      }
      clipToOutline = true
      elevation = t.dp(16f)
      isClickable = true
    }
    val header = LinearLayout(ctx).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(t.dpi(14f), t.dpi(12f), t.dpi(10f), t.dpi(10f))
    }
    val top = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
    countsView = TextView(ctx).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f); typeface = bold; setTextColor(t.ink); maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    top.addView(countsView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    val close = CollapseButton(ctx, t).apply {
      contentDescription = "접기"
      setOnClickListener { collapse(animate = true) }
    }
    top.addView(close, LinearLayout.LayoutParams(t.dpi(48f), t.dpi(48f)))
    header.addView(top)
    subtitle = TextView(ctx).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f); setTextColor(t.muted); maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      setOnClickListener { onApp() }
    }
    header.addView(subtitle, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    p.addView(header)
    p.addView(View(ctx).apply { setBackgroundColor(t.line) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, t.dpi(1f)))
    val lv = ListView(ctx).apply {
      divider = null
      dividerHeight = 0
      selector = GradientDrawable().apply { setColor(Color.TRANSPARENT) }
      isVerticalFadingEdgeEnabled = true
      setFadingEdgeLength(t.dpi(36f))
      scrollBarSize = t.dpi(3f)
      isVerticalScrollBarEnabled = true
      setPadding(0, t.dpi(2f), 0, t.dpi(8f))
      clipToPadding = false
      adapter = this@PanelController.adapter
      setOnItemClickListener { _, _, pos, _ ->
        when (val row = rows.getOrNull(pos)) {
          is Row.Item -> onItem(row.item)
          is Row.Footer -> onApp()
          else -> Unit
        }
      }
    }
    list = lv
    p.addView(lv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    return p
  }

  private fun countsText(s: StatusSnapshot): CharSequence {
    val b = SpannableStringBuilder()
    fun part(sym: String, color: Int, label: String, n: Int) {
      if (b.isNotEmpty()) b.append("   ")
      val st = b.length
      b.append(sym)
      b.setSpan(ForegroundColorSpan(color), st, b.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      // 한국어 기기에서는 ●·◔ 가 CJK 글꼴(전각)로 대체돼 점이 커진다. 기호만 영어 글꼴로 고정한다(API 34 VM ko-KR 확인).
      b.setSpan(LocaleSpan(Locale.ENGLISH), st, b.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      b.append(" $label $n")
    }
    part("●", t.decide, "결정", s.counts.decision)
    part("●", t.review, "리뷰", s.counts.review)
    part("◔", t.running, "진행", s.counts.running)
    return b
  }

  private fun bindSubtitle(v: TextView, s: StatusSnapshot, f: Freshness) {
    val hhmm = if (s.updatedAt > 0) SimpleDateFormat("HH:mm", Locale.KOREA).format(Date(s.updatedAt)) else "--:--"
    when (f) {
      Freshness.LIVE, Freshness.REFRESHING -> {
        val hosts = if (s.hosts.online < s.hosts.total) "컴퓨터 ${s.hosts.online}/${s.hosts.total}대" else "컴퓨터 ${s.hosts.total}대"
        v.text = "Paseo · $hosts · $hhmm 갱신"
        v.setTextColor(t.muted)
      }
      Freshness.STALE -> { v.text = "연결 끊김 · $hhmm 기준"; v.setTextColor(t.decide) }
      Freshness.NO_SOURCE -> { v.text = "Paseo가 실행 중이 아님 · 눌러서 열기"; v.setTextColor(t.muted) }
    }
  }

  private fun buildRows(s: StatusSnapshot): List<Row> {
    val out = ArrayList<Row>()
    for (g in Group.ORDER) {
      val items = s.items.filter { it.group == g }
      if (items.isEmpty()) continue
      val count = when (g) { Group.DECISION -> s.counts.decision; Group.REVIEW -> s.counts.review; else -> s.counts.running }
      out += Row.Section(g, count)
      items.forEach { out += Row.Item(it) }
    }
    if (s.items.isEmpty()) out += Row.Empty
    val more = s.counts.total - s.items.size
    if (more > 0) out += Row.Footer(more)
    return out
  }

  /** 행 높이 추정으로 패널 내용 높이를 잡는다(ListView 는 미리 잴 수 없다). */
  private fun contentHeight(): Int {
    var h = t.dp(12f + 48f + 16f + 10f + 1f + 10f)
    for (r in rows) h += when (r) {
      is Row.Section -> t.dp(32f)
      is Row.Item -> t.dp(62f)
      is Row.Footer -> t.dp(46f)
      Row.Empty -> t.dp(64f)
    }
    return h.toInt()
  }

  private fun groupColor(item: StatusItem) = when {
    item.kind == "error" -> t.error
    item.group == Group.DECISION -> t.decide
    item.group == Group.REVIEW -> t.review
    else -> t.muted
  }

  private fun sectionLabel(g: String) = when (g) { Group.DECISION -> "결정 필요"; Group.REVIEW -> "리뷰 필요"; else -> "진행 중" }

  private inner class Adapter : BaseAdapter() {
    override fun getCount() = rows.size
    override fun getItem(position: Int): Any = rows[position]
    override fun getItemId(position: Int) = position.toLong()
    override fun getViewTypeCount() = 4
    override fun getItemViewType(position: Int) = when (rows[position]) {
      is Row.Section -> 0
      is Row.Item -> 1
      is Row.Footer -> 2
      Row.Empty -> 3
    }
    override fun isEnabled(position: Int) = rows[position] is Row.Item || rows[position] is Row.Footer

    override fun getView(position: Int, convertView: View?, parent: ViewGroup): View = when (val row = rows[position]) {
      is Row.Section -> sectionView(convertView as? TextView, row)
      is Row.Item -> itemView(convertView as? ItemHolder, row.item)
      is Row.Footer -> footerView(convertView as? TextView, row)
      Row.Empty -> (convertView as? TextView) ?: TextView(ctx).apply {
        text = "결정·리뷰할 채팅이 없습니다"; setTextColor(t.muted); setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        gravity = Gravity.CENTER; minHeight = t.dpi(64f)
      }
    }
  }

  private fun sectionView(v: TextView?, row: Row.Section): TextView {
    val tv = v ?: TextView(ctx).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f); typeface = bold
      setPadding(t.dpi(14f), t.dpi(10f), t.dpi(14f), t.dpi(2f))
    }
    val color = when (row.group) { Group.DECISION -> t.decide; Group.REVIEW -> t.review; else -> t.muted }
    val b = SpannableStringBuilder(sectionLabel(row.group))
    b.setSpan(ForegroundColorSpan(color), 0, b.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    b.append("  ${row.count}")
    tv.text = b
    tv.setTextColor(t.muted)
    return tv
  }

  private fun footerView(v: TextView?, row: Row.Footer): TextView {
    val tv = v ?: TextView(ctx).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f); typeface = bold; setTextColor(t.review)
      gravity = Gravity.CENTER; minHeight = t.dpi(48f)
      background = RippleDrawable(ColorStateList.valueOf(Color.argb(40, 255, 255, 255)), null, null)
    }
    tv.text = "+${row.more}개 더 — Paseo에서 보기"
    return tv
  }

  private inner class ItemHolder(c: Context) : LinearLayout(c) {
    val bar = View(c)
    val title = TextView(c)
    val age = TextView(c)
    val indicator = Indicator(c, t)
    val detail = TextView(c)
    val host = TextView(c)

    init {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = t.dpi(56f)
      setPadding(0, t.dpi(8f), t.dpi(6f), t.dpi(8f))
      layoutParams = android.widget.AbsListView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
      addView(bar, LayoutParams(t.dpi(4f), t.dpi(36f)).apply { leftMargin = t.dpi(8f); rightMargin = t.dpi(10f) })
      val col = LinearLayout(c).apply { orientation = VERTICAL }
      val l1 = LinearLayout(c).apply { orientation = HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
      title.apply { setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f); typeface = bold; setTextColor(t.ink); maxLines = 1; ellipsize = TextUtils.TruncateAt.END }
      age.apply { setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f); setTextColor(t.muted); maxLines = 1 }
      l1.addView(title, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      l1.addView(age, LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = t.dpi(8f) })
      val l2 = LinearLayout(c).apply { orientation = HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
      detail.apply { setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f); maxLines = 1; ellipsize = TextUtils.TruncateAt.END }
      host.apply { setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f); typeface = bold; setTextColor(t.muted); maxLines = 1 }
      l2.addView(indicator, LayoutParams(t.dpi(14f), t.dpi(14f)).apply { rightMargin = t.dpi(6f) })
      l2.addView(detail, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      l2.addView(host, LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = t.dpi(8f) })
      col.addView(l1)
      col.addView(l2, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = t.dpi(3f) })
      addView(col, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      addView(Chevron(c, t), LayoutParams(t.dpi(20f), t.dpi(20f)).apply { leftMargin = t.dpi(6f) })
    }
  }

  private fun itemView(v: ItemHolder?, item: StatusItem): View {
    val h = v ?: ItemHolder(ctx)
    val color = groupColor(item)
    val ago = item.group != Group.RUNNING
    val ageText = if (item.since > 0) ageLabel(item.since, System.currentTimeMillis(), ago, PillStrings.KO) else ""
    val detail = item.detail.ifBlank { LockPresentation.kindLabel(item.kind) }
    h.bar.background = GradientDrawable().apply { setColor(color); cornerRadius = t.dp(2f) }
    h.title.text = listOf(item.project, item.title).filter { it.isNotBlank() }.joinToString(" · ")
    h.age.text = ageText
    h.detail.text = detail
    h.detail.setTextColor(if (item.group == Group.RUNNING && item.kind != "error") t.runningText else color)
    h.host.text = item.host
    h.indicator.set(
      when {
        item.kind == "error" -> Indicator.Kind.ERROR
        item.group == Group.RUNNING -> Indicator.Kind.ARC
        else -> Indicator.Kind.DOT
      },
      if (item.group == Group.RUNNING && item.kind != "error") t.running else color,
    )
    val tint = if (item.group == Group.DECISION) Color.argb(26, Color.red(t.decide), Color.green(t.decide), Color.blue(t.decide)) else Color.TRANSPARENT
    val shape = GradientDrawable().apply { setColor(tint); cornerRadius = t.dp(10f) }
    val inset = android.graphics.drawable.InsetDrawable(shape, t.dpi(6f), t.dpi(1f), t.dpi(6f), t.dpi(1f))
    h.background = RippleDrawable(ColorStateList.valueOf(Color.argb(40, 255, 255, 255)), inset, inset)
    h.contentDescription = listOf(
      when (item.group) { Group.DECISION -> "결정 필요"; Group.REVIEW -> "리뷰 필요"; else -> "진행 중" },
      "${item.project} ${item.title}".trim(), detail, item.host, ageText,
    ).filter { it.isNotBlank() }.joinToString(", ")
    return h
  }

  // ---------- 닫기 계기 ----------

  private inner class PanelRoot(c: Context) : FrameLayout(c) {
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
      if (event.actionMasked == MotionEvent.ACTION_DOWN) collapse(animate = true)
      return true
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
      if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
        val p = panel ?: return false
        val inside = ev.x >= p.left && ev.x < p.right && ev.y >= p.top && ev.y < p.bottom
        if (!inside) return true
      }
      return false
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
      if (event.keyCode == KeyEvent.KEYCODE_BACK) {
        if (event.action == KeyEvent.ACTION_UP) collapse(animate = true)
        return true
      }
      return super.dispatchKeyEvent(event)
    }

    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
      super.onWindowFocusChanged(hasWindowFocus)
      // 홈·최근 앱으로 포커스를 잃으면 접는다. 열자마자 오는 false 는 무시한다.
      if (!hasWindowFocus && isAttachedToWindow && hadFocus) collapse(animate = false)
      if (hasWindowFocus) hadFocus = true
    }
    private var hadFocus = false
  }

  private fun registerBack(r: View) {
    if (Build.VERSION.SDK_INT < 33) return
    r.post {
      val d = r.findOnBackInvokedDispatcher() ?: return@post
      val cb = android.window.OnBackInvokedCallback { collapse(animate = true) }
      d.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb)
      backCallback = cb
    }
  }

  private fun unregisterBack(r: View) {
    if (Build.VERSION.SDK_INT < 33) return
    val cb = backCallback as? android.window.OnBackInvokedCallback ?: return
    runCatching { r.findOnBackInvokedDispatcher()?.unregisterOnBackInvokedCallback(cb) }
    backCallback = null
  }

  /**
   * 홈·최근 앱 키. 패널 창이 포커스를 쥔 채 남아 onWindowFocusChanged(false) 가 오지 않으므로(API 34 VM 확인)
   * 시스템이 보내는 ACTION_CLOSE_SYSTEM_DIALOGS 로 접는다.
   */
  private var homeReceiver: android.content.BroadcastReceiver? = null
  private var homeKeys = 0

  private fun registerHomeKey() {
    val rcv = object : android.content.BroadcastReceiver() {
      override fun onReceive(c: Context, i: android.content.Intent) {
        homeKeys++
        android.util.Log.i("PaseoLiveStatus", "panel close_system_dialogs reason=${i.getStringExtra("reason")}")
        collapse(animate = false)
      }
    }
    @Suppress("DEPRECATION")
    androidx.core.content.ContextCompat.registerReceiver(
      ctx, rcv, android.content.IntentFilter(android.content.Intent.ACTION_CLOSE_SYSTEM_DIALOGS),
      androidx.core.content.ContextCompat.RECEIVER_EXPORTED,
    )
    homeReceiver = rcv
  }

  private fun unregisterHomeKey() {
    homeReceiver?.let { runCatching { ctx.unregisterReceiver(it) } }
    homeReceiver = null
  }

  fun dump(pw: PrintWriter) {
    pw.println("ls.panel.visible=$visible")
    val p = panel ?: return
    val loc = IntArray(2)
    p.getLocationOnScreen(loc)
    pw.println("ls.panel.frame=${loc[0]},${loc[1]},${loc[0] + p.width},${loc[1] + p.height}")
    pw.println("ls.panel.rows=${rows.size}")
    val lv = list ?: return
    pw.println("ls.panel.first=${lv.firstVisiblePosition} last=${lv.lastVisiblePosition}")
    for (i in 0 until lv.childCount) {
      val child = lv.getChildAt(i)
      if (child is ItemHolder) {
        child.getLocationOnScreen(loc)
        pw.println("ls.panel.row0=${loc[0]},${loc[1]},${loc[0] + child.width},${loc[1] + child.height} pos=${lv.firstVisiblePosition + i}")
        break
      }
    }
  }
}

/** 행 상태 표시: 점, 오류(!), 정지 호. */
internal class Indicator(c: Context, private val t: OverlayTheme) : View(c) {
  enum class Kind { DOT, ERROR, ARC }
  private var kind = Kind.DOT
  private var color = Color.WHITE
  private val p = Paint(Paint.ANTI_ALIAS_FLAG)
  private val r = RectF()

  fun set(k: Kind, c: Int) { kind = k; color = c; invalidate() }

  override fun onDraw(canvas: Canvas) {
    val cx = width / 2f
    val cy = height / 2f
    p.color = color
    when (kind) {
      Kind.DOT -> { p.style = Paint.Style.FILL; canvas.drawCircle(cx, cy, t.dp(4f), p) }
      Kind.ERROR -> {
        p.style = Paint.Style.FILL; canvas.drawCircle(cx, cy, t.dp(6.5f), p)
        p.color = Color.WHITE; p.textSize = t.dp(10f); p.typeface = Typeface.DEFAULT_BOLD; p.textAlign = Paint.Align.CENTER
        val fm = p.fontMetrics
        canvas.drawText("!", cx, cy - (fm.ascent + fm.descent) / 2, p)
      }
      Kind.ARC -> {
        p.style = Paint.Style.STROKE; p.strokeWidth = t.dp(2f); p.strokeCap = Paint.Cap.ROUND
        val rr = t.dp(4.5f)
        r.set(cx - rr, cy - rr, cx + rr, cy + rr)
        canvas.drawArc(r, -90f, 270f, false, p)
      }
    }
  }
}

/** 오른쪽 꺾쇠. */
internal class Chevron(c: Context, private val t: OverlayTheme) : View(c) {
  private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
  override fun onDraw(canvas: Canvas) {
    p.color = t.muted; p.strokeWidth = t.dp(1.8f)
    val cx = width / 2f
    val cy = height / 2f
    val s = t.dp(4f)
    canvas.drawLine(cx - s / 2, cy - s, cx + s / 2, cy, p)
    canvas.drawLine(cx + s / 2, cy, cx - s / 2, cy + s, p)
  }
}

/** 접기 버튼: 지름 32dp 원 + 안쪽을 향한 모서리 네 개. 터치 영역은 48dp. */
internal class CollapseButton(c: Context, private val t: OverlayTheme) : View(c) {
  private val bg = Paint(Paint.ANTI_ALIAS_FLAG)
  private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND }
  init {
    isClickable = true
    isFocusable = true
    background = RippleDrawable(ColorStateList.valueOf(Color.argb(40, 255, 255, 255)), null, GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Color.WHITE) })
  }
  override fun onDraw(canvas: Canvas) {
    val cx = width / 2f
    val cy = height / 2f
    bg.color = t.panel2
    canvas.drawCircle(cx, cy, t.dp(16f), bg)
    line.color = t.ink; line.strokeWidth = t.dp(1.8f)
    val a = t.dp(2f)
    val b = t.dp(6f)
    for ((sx, sy) in listOf(-1f to -1f, 1f to -1f, -1f to 1f, 1f to 1f)) {
      val x = cx + sx * a
      val y = cy + sy * a
      canvas.drawLine(x, y, x + sx * (b - a), y, line)
      canvas.drawLine(x, y, x, y + sy * (b - a), line)
    }
  }
}
