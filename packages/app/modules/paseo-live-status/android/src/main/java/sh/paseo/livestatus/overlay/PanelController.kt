package sh.paseo.livestatus.overlay

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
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
import kotlin.math.ceil
import sh.paseo.livestatus.Freshness
import sh.paseo.livestatus.Group
import sh.paseo.livestatus.LockPresentation
import sh.paseo.livestatus.StatusItem
import sh.paseo.livestatus.StatusSnapshot
import sh.paseo.livestatus.placeLabel

/**
 * 펼친 패널 창(전체 화면 스크림 + 패널). 열 때 만들고 닫으면 창을 뗀다.
 *
 * 글의 위계: 1차 = 채팅 제목·결정/리뷰 상태(왼쪽, 큰 글자), 2차 = 프로젝트·경과 시간(둘째 줄 오른쪽, 작은 글자),
 * 3차 = 컴퓨터(행에서는 [placeLabel] 이 필요하다고 볼 때만, 머리에서는 대수만).
 */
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
  private var counts: List<CountChip> = emptyList()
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
    val rect = OverlayGeometry.panelRect(b, pillFrame[1], edge, t.density, swDp, contentHeight(p.getChildAt(0)))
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
    bindCounts(s)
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
      root = null; panel = null; list = null; counts = emptyList(); subtitle = null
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
    p.addView(buildHeader())
    p.addView(View(ctx).apply { setBackgroundColor(t.line) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, t.dpi(1f)))
    val lv = ListView(ctx).apply {
      divider = null
      dividerHeight = 0
      selector = GradientDrawable().apply { setColor(Color.TRANSPARENT) }
      isVerticalFadingEdgeEnabled = true
      setFadingEdgeLength(t.dpi(36f))
      scrollBarSize = t.dpi(3f)
      isVerticalScrollBarEnabled = true
      setPadding(0, t.dpi(LIST_TOP_DP), 0, t.dpi(LIST_BOTTOM_DP))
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

  /** 머리: 왼쪽에 건수(1차)와 컴퓨터 대수·갱신 시각(3차) 두 줄, 오른쪽에 접기 버튼. */
  private fun buildHeader(): View {
    val header = LinearLayout(ctx).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(t.dpi(SIDE_DP), t.dpi(4f), t.dpi(6f), t.dpi(4f))
    }
    val texts = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
    val chips = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
    counts = listOf(Mark.DECISION to "결정", Mark.REVIEW to "리뷰", Mark.RUNNING to "진행").map { (mark, label) ->
      CountChip(ctx, mark, label).also {
        chips.addView(it, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = t.dpi(12f) })
      }
    }
    texts.addView(chips)
    subtitle = TextView(ctx).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, SUBTITLE_SP); maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      setOnClickListener { onApp() }
    }
    texts.addView(subtitle, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = t.dpi(2f) })
    header.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    header.addView(
      CollapseButton(ctx, t).apply {
        contentDescription = "접기"
        setOnClickListener { collapse(animate = true) }
      },
      LinearLayout.LayoutParams(t.dpi(48f), t.dpi(48f)),
    )
    return header
  }

  private inner class CountChip(c: Context, mark: Mark, private val label: String) : LinearLayout(c) {
    private val text = TextView(c).apply { setTextSize(TypedValue.COMPLEX_UNIT_SP, COUNT_SP); typeface = bold; maxLines = 1 }

    init {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      addView(StatusMarkView(c, t, HEADER_MARK_SCALE).also { it.mark = mark }, LayoutParams(t.dpi(15f), t.dpi(15f)).apply { rightMargin = t.dpi(4f) })
      addView(text)
    }

    /** 0건은 눈에 덜 띄게 한다. */
    fun bind(n: Int) {
      text.text = "$label $n"
      text.setTextColor(if (n == 0) t.muted else t.ink)
      getChildAt(0).alpha = if (n == 0) 0.45f else 1f
    }
  }

  private fun bindCounts(s: StatusSnapshot) {
    counts.zip(listOf(s.counts.decision, s.counts.review, s.counts.running)) { chip, n -> chip.bind(n) }
  }

  private fun bindSubtitle(v: TextView, s: StatusSnapshot, f: Freshness) {
    val hhmm = if (s.updatedAt > 0) SimpleDateFormat("HH:mm", Locale.KOREA).format(Date(s.updatedAt)) else "--:--"
    when (f) {
      Freshness.LIVE, Freshness.REFRESHING -> {
        val hosts = if (s.hosts.online < s.hosts.total) "컴퓨터 ${s.hosts.online}/${s.hosts.total}대" else "컴퓨터 ${s.hosts.total}대"
        v.text = "$hosts · $hhmm 갱신"
        v.setTextColor(t.muted)
      }
      Freshness.STALE -> { v.text = "연결 끊김 · $hhmm 기준"; v.setTextColor(t.decideText) }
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

  /** 패널 내용 높이. 글이 모두 한 줄이라 종류별로 하나만 재면 된다(글꼴 크기 설정이 그대로 반영된다). */
  private fun contentHeight(header: View): Int {
    val parent = FrameLayout(ctx)
    val heights = HashMap<Int, Int>()
    val list = rows.indices.sumOf { i ->
      heights.getOrPut(adapter.getItemViewType(i)) { measuredHeight(adapter.getView(i, null, parent)) }
    }
    return measuredHeight(header) + t.dpi(1f) + t.dpi(LIST_TOP_DP) + list + t.dpi(LIST_BOTTOM_DP)
  }

  private fun measuredHeight(v: View): Int {
    val any = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
    v.measure(any, any)
    return v.measuredHeight
  }

  /** 상태 글자색. 진행 중은 급하지 않으므로 색을 쓰지 않는다(표시만 파랑). */
  private fun statusTextColor(group: String, isError: Boolean = false) = when {
    isError -> t.errorText
    group == Group.DECISION -> t.decideText
    group == Group.REVIEW -> t.reviewText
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
      setTextSize(TypedValue.COMPLEX_UNIT_SP, SECTION_SP); typeface = bold
      setPadding(t.dpi(SIDE_DP), t.dpi(10f), t.dpi(SIDE_DP), t.dpi(2f))
    }
    val b = SpannableStringBuilder(sectionLabel(row.group))
    b.setSpan(ForegroundColorSpan(statusTextColor(row.group)), 0, b.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    b.append("  ${row.count}")
    tv.text = b
    tv.setTextColor(t.muted)
    return tv
  }

  private fun footerView(v: TextView?, row: Row.Footer): TextView {
    val tv = v ?: TextView(ctx).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f); typeface = bold; setTextColor(t.ink)
      gravity = Gravity.CENTER; minHeight = t.dpi(48f)
      background = RippleDrawable(ColorStateList.valueOf(t.ripple), null, null)
    }
    tv.text = "+${row.more}개 더 — Paseo에서 보기"
    return tv
  }

  /**
   * 행. 1줄: 상태 표시 + 제목(폭 전체). 2줄: 상태 글 ↔ 프로젝트·경과 시간.
   * 행 전체가 눌리고 물결이 보이므로 꺾쇠는 두지 않는다(그 폭을 제목에 준다).
   */
  private inner class ItemHolder(c: Context) : LinearLayout(c) {
    val mark = StatusMarkView(c, t, ROW_MARK_SCALE)
    val title = line(TITLE_SP).apply { typeface = bold; setTextColor(t.ink) }
    val detail = line(STATUS_SP)
    val place = line(META_SP).apply { setTextColor(t.muted) }
    val age = line(META_SP).apply { setTextColor(t.muted) }

    private fun line(sp: Float) = TextView(context).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, sp); maxLines = 1; ellipsize = TextUtils.TruncateAt.END
    }

    init {
      orientation = VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = t.dpi(56f)
      layoutParams = android.widget.AbsListView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
      val l1 = LinearLayout(c).apply { orientation = HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
      l1.addView(mark, LayoutParams(t.dpi(MARK_SLOT_DP), t.dpi(MARK_SLOT_DP)).apply { rightMargin = t.dpi(MARK_GAP_DP) })
      l1.addView(title, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      val l2 = LinearLayout(c).apply { orientation = HORIZONTAL }
      l2.addView(detail, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      l2.addView(place, LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = t.dpi(META_GAP_DP) })
      l2.addView(age, LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = t.dpi(META_GAP_DP) })
      addView(l1, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      addView(l2, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = t.dpi(MARK_SLOT_DP + MARK_GAP_DP) })
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      if (MeasureSpec.getMode(widthMeasureSpec) != MeasureSpec.UNSPECIFIED) {
        val line = MeasureSpec.getSize(widthMeasureSpec) - paddingLeft - paddingRight - t.dpi(MARK_SLOT_DP + MARK_GAP_DP)
        val free = line - ceil(age.paint.measureText(age.text.toString())).toInt() - 2 * t.dpi(META_GAP_DP)
        val max = OverlayGeometry.placeMaxWidth(free, ceil(detail.paint.measureText(detail.text.toString())).toInt())
        if (place.maxWidth != max) place.maxWidth = max
      }
      super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }
  }

  private fun itemView(v: ItemHolder?, item: StatusItem): View {
    val h = v ?: ItemHolder(ctx)
    val ago = item.group != Group.RUNNING
    val ageText = if (item.since > 0) ageLabel(item.since, System.currentTimeMillis(), ago, PillStrings.KO) else ""
    val detail = item.detail.ifBlank { LockPresentation.kindLabel(item.kind) }
    h.mark.mark = Mark.of(item)
    h.title.text = item.title.ifBlank { item.project }
    h.detail.text = detail
    h.detail.setTextColor(statusTextColor(item.group, isError = item.kind == "error"))
    h.place.text = placeLabel(item, snapshot?.items.orEmpty())
    h.age.text = ageText
    val tint = if (item.group == Group.DECISION) Color.argb(26, Color.red(t.decide), Color.green(t.decide), Color.blue(t.decide)) else Color.TRANSPARENT
    val shape = GradientDrawable().apply { setColor(tint); cornerRadius = t.dp(10f) }
    val inset = android.graphics.drawable.InsetDrawable(shape, t.dpi(6f), t.dpi(1f), t.dpi(6f), t.dpi(1f))
    // 물결 마스크는 inset 안쪽에 겹쳐 놓이므로 여백 없는 모양을 따로 준다(같은 drawable 을 쓰면 여백이 두 번 들어간다).
    val rippleMask = GradientDrawable().apply { setColor(Color.WHITE); cornerRadius = t.dp(10f) }
    h.background = RippleDrawable(ColorStateList.valueOf(t.ripple), inset, rippleMask)
    // InsetDrawable 배경은 뷰의 안쪽 여백을 자기 값으로 바꾼다. 배경을 넣은 뒤에 정한다.
    h.setPadding(t.dpi(SIDE_DP), t.dpi(7f), t.dpi(SIDE_DP), t.dpi(7f))
    // TalkBack: 화면의 위계 순서로 읽는다. 화면에서 뺀 컴퓨터 이름은 맨 끝에 남긴다.
    h.contentDescription = listOf(sectionLabel(item.group), item.title, detail, ageText, item.project, item.host)
      .filter { it.isNotBlank() }.joinToString(", ")
    return h
  }

  private companion object {
    // 글자 크기(sp). 제목이 가장 크고, 머리 건수도 제목보다 작다.
    const val TITLE_SP = 16f
    const val COUNT_SP = 14f
    const val STATUS_SP = 13f
    const val SECTION_SP = 12f
    const val META_SP = 12f
    const val SUBTITLE_SP = 11f

    const val SIDE_DP = 14f
    const val MARK_SLOT_DP = 16f
    const val MARK_GAP_DP = 8f
    const val META_GAP_DP = 8f
    const val LIST_TOP_DP = 2f
    const val LIST_BOTTOM_DP = 8f
    const val ROW_MARK_SCALE = 1.3f
    const val HEADER_MARK_SCALE = 1.15f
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

/** 접기 버튼: 지름 32dp 원 + 안쪽을 향한 모서리 네 개. 터치 영역은 48dp. */
internal class CollapseButton(c: Context, private val t: OverlayTheme) : View(c) {
  private val bg = Paint(Paint.ANTI_ALIAS_FLAG)
  private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND }
  init {
    isClickable = true
    isFocusable = true
    background = RippleDrawable(ColorStateList.valueOf(t.ripple), null, GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Color.WHITE) })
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
