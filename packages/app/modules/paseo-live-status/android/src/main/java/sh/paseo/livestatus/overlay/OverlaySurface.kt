package sh.paseo.livestatus.overlay

import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.app.Service
import android.content.Context
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.Point
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.FrameLayout
import java.io.PrintWriter
import sh.paseo.livestatus.DebugInject
import sh.paseo.livestatus.DeepLinks
import sh.paseo.livestatus.Freshness
import sh.paseo.livestatus.LiveStatusController
import sh.paseo.livestatus.LiveStatusPrefs
import sh.paseo.livestatus.StatusItem
import sh.paseo.livestatus.StatusSnapshot
import sh.paseo.livestatus.StatusStore
import sh.paseo.livestatus.StatusSurface

/** 알약 창과 패널 창을 관리한다. 표시 조건은 [sync] 한 곳에서 계산한다. */
internal class OverlaySurface(private val service: Service) : StatusSurface {
  private val TAG = "PaseoLiveStatus"
  private val main = Handler(Looper.getMainLooper())
  private val windowCtx: Context = if (Build.VERSION.SDK_INT >= 30) {
    val display = service.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
    service.createWindowContext(display, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, null)
  } else {
    service
  }
  private val wm = windowCtx.getSystemService(WindowManager::class.java)
  private val theme = OverlayTheme(windowCtx)
  private val pill = PillView(windowCtx, theme)
  private val root = object : FrameLayout(windowCtx) {
    override fun onConfigurationChanged(newConfig: Configuration?) {
      super.onConfigurationChanged(newConfig)
      onDisplayChanged()
    }
  }
  private val params = WindowManager.LayoutParams(
    WindowManager.LayoutParams.WRAP_CONTENT,
    WindowManager.LayoutParams.WRAP_CONTENT,
    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
      WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
    PixelFormat.TRANSLUCENT,
  ).apply {
    title = "PaseoStatusPill"
    gravity = Gravity.TOP or Gravity.LEFT
    windowAnimations = 0
    if (Build.VERSION.SDK_INT >= 28) layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
  }

  private var panel: PanelController? = null
  private var pillAttached = false
  private var snapshot: StatusSnapshot = StatusStore.current(service)
  private var freshness: Freshness = StatusStore.freshness(service)
  /** 움직일 수 있는 범위 안의 비율 0~1. */
  private var xFrac = 1f
  private var yFrac = 0.3f
  private var touching = false
  private var dragging = false
  private var lastReason = ""
  private var pulseStarts = 0
  private var lastPulseKey: String? = null
  private var lastPulseDecision = 0
  private var lastPulseAt = 0L

  init {
    root.clipChildren = false
    root.addView(pill, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    pill.setOnTouchListener(DragTouch())
    loadPosition()
  }

  // ---------- 상태 ----------

  override fun onSnapshot(ctx: Context, s: StatusSnapshot) {
    val prev = pill.model
    snapshot = s
    freshness = StatusStore.freshness(ctx)
    val lastLive = StatusStore.lastLiveAtWallClock(ctx)
    val staleMs = if (lastLive > 0) System.currentTimeMillis() - lastLive else 0L
    pill.maxPillWidthPx = maxPillWidth(bounds())
    val m = pillModel(s, freshness, staleMs, PillStrings.KO)
    pill.bind(m)
    if (m.mode != PillMode.DECISION) {
      pill.stopPulse()
    } else if (prev == null || prev.mode != PillMode.DECISION || m.decision > prev.decision || m.topDecisionKey != prev.topDecisionKey) {
      // 같은 결정이 잠깐 빠졌다 돌아온 것(깜빡임)은 "새 결정"이 아니다. 직전 맥동 창(30초) 안이면 다시 돌리지 않는다.
      // M3(2초 간격 결정↔보통 30회)에서 매번 다시 돌아 CPU 2.06초/60초로 합격선(1.51초)을 넘었다.
      val flap = m.decision <= lastPulseDecision && m.topDecisionKey == lastPulseKey &&
        SystemClock.uptimeMillis() - lastPulseAt < OverlayTheme.PULSE_BURST_MS
      if (!flap) maybeStartPulse()
    }
    if (pillAttached) relayout()
    panel?.bind(s, freshness)
    scheduleStaleTick(m)
  }

  private val staleTick = Runnable { onSnapshot(service, StatusStore.current(service)) }

  /** STALE 꼬리의 경과(분)를 갱신한다. 알약이 보일 때만. */
  private fun scheduleStaleTick(m: PillModel) {
    main.removeCallbacks(staleTick)
    if (pillAttached && m.mode == PillMode.STALE && freshness == Freshness.STALE) main.postDelayed(staleTick, 60_000L)
  }

  private fun shouldShow(): Boolean {
    val c = LiveStatusPrefs.read(service)
    val power = service.getSystemService(PowerManager::class.java)
    val keyguard = service.getSystemService(KeyguardManager::class.java)
    return c.enabled && c.overlay && Settings.canDrawOverlays(service) && power.isInteractive &&
      (!keyguard.isKeyguardLocked || DebugInject.ignoreKeyguard) &&
      (c.showInApp || !LiveStatusController.appForeground)
  }

  fun sync(reason: String) {
    lastReason = reason
    params.alpha = windowAlpha()
    val show = shouldShow()
    if (show && !pillAttached) attachPill()
    else if (!show && pillAttached) detachPill()
    else if (show) {
      updateWindow()
      if (reason == "screen_on") maybeStartPulse()
    }
    Log.i(TAG, "pill visible=$pillAttached reason=$reason")
  }

  private fun animationsOn() = Settings.Global.getFloat(service.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) != 0f

  private fun maybeStartPulse() {
    val power = service.getSystemService(PowerManager::class.java)
    if (pill.model?.mode == PillMode.DECISION && pillAttached && power.isInteractive && animationsOn()) {
      pill.startPulse()
      pulseStarts++
      lastPulseKey = pill.model?.topDecisionKey
      lastPulseDecision = pill.model?.decision ?: 0
      lastPulseAt = SystemClock.uptimeMillis()
    }
  }

  // ---------- 창 ----------

  private fun attachPill() {
    try {
      pill.bind(pill.model ?: pillModel(snapshot, freshness, 0, PillStrings.KO))
      applyPosition()
      wm.addView(root, params)
      pillAttached = true
      maybeStartPulse()
      scheduleStaleTick(pill.model!!)
    } catch (e: Exception) {
      Log.w(TAG, "pill_attach_failed ${e.javaClass.simpleName}: ${e.message}")
      pillAttached = false
    }
  }

  private fun detachPill() {
    panel?.collapse(animate = false)
    pill.stopPulse()
    dragging = false
    touching = false
    main.removeCallbacks(staleTick)
    runCatching { wm.removeViewImmediate(root) }
    pillAttached = false
  }

  fun runAfterFirstDraw(block: () -> Unit) {
    if (!pillAttached) return
    val vto = root.viewTreeObserver
    vto.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
      override fun onPreDraw(): Boolean {
        root.viewTreeObserver.removeOnPreDrawListener(this)
        main.post(block)
        return true
      }
    })
    root.invalidate()
  }

  fun onDisplayChanged() {
    panel?.collapse(animate = false)
    dragging = false
    loadPosition()
    if (pillAttached) {
      pill.maxPillWidthPx = maxPillWidth(bounds())
      pill.model?.let { pill.bind(it) }
      applyPosition()
      updateWindow()
    }
  }

  private fun relayout() {
    if (dragging) measurePill() else applyPosition()
    updateWindow()
  }

  private fun measurePill() {
    val spec = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
    pill.measure(spec, spec)
  }

  internal fun bounds(): Bounds {
    if (Build.VERSION.SDK_INT >= 30) {
      val m = wm.currentWindowMetrics
      val ins = m.windowInsets.getInsetsIgnoringVisibility(
        // 홈 제스처 구역에서 시작한 끌기는 시스템이 가로채므로 그 구역도 뺀다.
        WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.mandatorySystemGestures(),
      )
      return Bounds(m.bounds.width(), m.bounds.height(), ins.top, ins.bottom, ins.left, ins.right)
    }
    @Suppress("DEPRECATION")
    val size = Point().also { wm.defaultDisplay.getRealSize(it) }
    val res = service.resources
    val id = res.getIdentifier("status_bar_height", "dimen", "android")
    val top = if (id > 0) res.getDimensionPixelSize(id) else 0
    return Bounds(size.x, size.y, top, 0, 0, 0)
  }

  private fun maxPillWidth(b: Bounds) = minOf((b.w * OverlayTheme.MAX_WIDTH_FRAC).toInt(), theme.dpi(OverlayTheme.MAX_WIDTH_DP))

  private fun bucket(): String {
    val cfg = windowCtx.resources.configuration
    return OverlayGeometry.bucket(cfg.smallestScreenWidthDp, cfg.orientation == Configuration.ORIENTATION_LANDSCAPE)
  }

  private fun loadPosition() {
    val saved = LiveStatusPrefs.readPos(service, bucket())
    xFrac = saved?.first ?: 1f
    yFrac = saved?.second ?: 0.3f
  }

  private fun edgeGap() = theme.dpi(OverlayTheme.EDGE_GAP_DP)

  private fun applyPosition() {
    val b = bounds()
    measurePill()
    params.x = OverlayGeometry.xFromFrac(xFrac, b, pill.measuredWidth)
    params.y = OverlayGeometry.yFromFrac(yFrac, b, pill.measuredHeight, edgeGap())
  }

  /** 손을 대고 있는 동안은 설정과 관계없이 또렷하게 보인다. */
  private fun windowAlpha(): Float = if (touching) 1f else LiveStatusPrefs.read(service).overlayOpacity / 100f

  private fun setTouching(on: Boolean) {
    touching = on
    params.alpha = windowAlpha()
    updateWindow()
  }

  private fun updateWindow() {
    if (pillAttached) runCatching { wm.updateViewLayout(root, params) }
  }

  private inner class DragTouch : View.OnTouchListener {
    private val slop = ViewConfiguration.get(windowCtx).scaledTouchSlop
    private val longPress = ViewConfiguration.getLongPressTimeout().toLong()
    private var downX = 0f
    private var downY = 0f
    private var downAt = 0L
    private var startLeft = 0
    private var startTop = 0

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouch(v: View, e: MotionEvent): Boolean {
      when (e.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = e.rawX; downY = e.rawY; downAt = SystemClock.uptimeMillis()
          startLeft = params.x; startTop = params.y; dragging = false
          setTouching(true)
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = e.rawX - downX
          val dy = e.rawY - downY
          if (kotlin.math.abs(dx) > slop || kotlin.math.abs(dy) > slop) dragging = true
          if (dragging) moveTo(e)
        }
        MotionEvent.ACTION_UP -> {
          // MOVE 좌표는 보간된 값이다. 정확한 마지막 자리는 UP 에만 있다.
          if (dragging) moveTo(e)
          val tap = !dragging &&
            OverlayGeometry.isTap(e.rawX - downX, e.rawY - downY, slop, SystemClock.uptimeMillis() - downAt, longPress)
          finishTouch()
          if (tap) {
            v.performClick()
            expand()
          }
        }
        MotionEvent.ACTION_CANCEL -> finishTouch()
      }
      return true
    }

    private fun moveTo(e: MotionEvent) {
      val b = bounds()
      params.x = OverlayGeometry.clampX(startLeft + (e.rawX - downX).toInt(), b, pill.measuredWidth)
      params.y = OverlayGeometry.clampY(startTop + (e.rawY - downY).toInt(), b, pill.measuredHeight, edgeGap())
      updateWindow()
    }

    /** 놓은 자리에 그대로 둔다. */
    private fun finishTouch() {
      if (dragging) {
        dragging = false
        val b = bounds()
        xFrac = OverlayGeometry.fracFromX(params.x, b, pill.measuredWidth)
        yFrac = OverlayGeometry.fracFromY(params.y, b, pill.measuredHeight, edgeGap())
        LiveStatusPrefs.writePos(service, bucket(), xFrac, yFrac)
        applyPosition() // 끄는 동안 바뀐 알약 폭을 반영한다.
        Log.i(TAG, "pill moved x=$xFrac y=$yFrac")
      }
      setTouching(false)
    }
  }

  // ---------- 펼침 ----------

  private fun expand() {
    if (freshness == Freshness.NO_SOURCE) {
      openApp()
      return
    }
    val p = panel ?: PanelController(windowCtx, wm, theme, ::openItem, ::openApp, ::onPanelClosed).also { panel = it }
    val b = bounds()
    val side = OverlayGeometry.sideOf(params.x + pill.measuredWidth / 2, b)
    pill.visibility = View.INVISIBLE
    p.expand(snapshot, freshness, b, pill.pillFrame(), side, windowCtx.resources.configuration.smallestScreenWidthDp)
  }

  private fun onPanelClosed() {
    pill.visibility = View.VISIBLE
  }

  private fun openItem(item: StatusItem) {
    panel?.collapse(animate = false)
    runCatching { service.startActivity(DeepLinks.agentIntent(service, item.serverId, item.agentId)) }
      .onSuccess { Log.i(TAG, "open item ${DeepLinks.agentUri(item.serverId, item.agentId)}") }
      .onFailure { Log.w(TAG, "open_item_failed ${it.javaClass.simpleName}: ${it.message}") }
  }

  private fun openApp() {
    panel?.collapse(animate = false)
    runCatching { service.startActivity(DeepLinks.appIntent(service)) }
      .onFailure { Log.w(TAG, "open_app_failed ${it.javaClass.simpleName}: ${it.message}") }
  }

  fun dump(pw: PrintWriter) {
    pw.println("ls.pill.visible=$pillAttached")
    pw.println("ls.pill.reason=$lastReason")
    pw.println("ls.pill.mode=${pill.model?.mode}")
    if (pillAttached) pw.println("ls.pill.frame=${pill.pillFrame().joinToString(",")}")
    pw.println("ls.pill.xFrac=$xFrac")
    pw.println("ls.pill.alpha=${params.alpha}")
    pw.println("ls.pill.yFrac=$yFrac")
    pw.println("ls.pill.pulse=${pill.pulsing}")
    pw.println("ls.pill.pulseStarts=$pulseStarts")
    pw.println("ls.pill.desc=${pill.contentDescription}")
    panel?.dump(pw) ?: pw.println("ls.panel.visible=false")
  }

  fun destroy() {
    panel?.collapse(animate = false)
    if (pillAttached) detachPill()
    main.removeCallbacksAndMessages(null)
  }
}
