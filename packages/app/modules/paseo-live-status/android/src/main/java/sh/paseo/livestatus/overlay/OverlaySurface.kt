package sh.paseo.livestatus.overlay

import android.animation.ValueAnimator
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
    windowAnimations = 0
    if (Build.VERSION.SDK_INT >= 28) layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
  }

  private var panel: PanelController? = null
  private var pillAttached = false
  private var snapshot: StatusSnapshot = StatusStore.current(service)
  private var freshness: Freshness = StatusStore.freshness(service)
  private var edge = Edge.RIGHT
  private var yFrac = 0.3f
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
    val show = shouldShow()
    if (show && !pillAttached) attachPill()
    else if (!show && pillAttached) detachPill()
    else if (show && reason == "screen_on") maybeStartPulse()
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
    loadPosition()
    if (pillAttached) {
      pill.maxPillWidthPx = maxPillWidth(bounds())
      pill.model?.let { pill.bind(it) }
      applyPosition()
      runCatching { wm.updateViewLayout(root, params) }
    }
  }

  private fun relayout() {
    measurePill()
    runCatching { wm.updateViewLayout(root, params) }
  }

  private fun measurePill() {
    val spec = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
    pill.measure(spec, spec)
  }

  internal fun bounds(): Bounds {
    if (Build.VERSION.SDK_INT >= 30) {
      val m = wm.currentWindowMetrics
      val ins = m.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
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

  private fun sideInset(b: Bounds, e: Edge) = if (e == Edge.LEFT) b.left else b.right

  private fun bucket(): String {
    val cfg = windowCtx.resources.configuration
    return OverlayGeometry.bucket(cfg.smallestScreenWidthDp, cfg.orientation == Configuration.ORIENTATION_LANDSCAPE)
  }

  private fun loadPosition() {
    val saved = LiveStatusPrefs.readPos(service, bucket())
    edge = if (saved?.first == "left") Edge.LEFT else Edge.RIGHT
    yFrac = saved?.second ?: 0.3f
  }

  private fun applyPosition() {
    val b = bounds()
    measurePill()
    params.gravity = Gravity.TOP or (if (edge == Edge.RIGHT) Gravity.RIGHT else Gravity.LEFT)
    params.x = sideInset(b, edge)
    params.y = OverlayGeometry.yFromFrac(yFrac, b, pill.measuredHeight, theme.dpi(OverlayTheme.EDGE_GAP_DP))
  }

  /** 현재 창의 화면 왼쪽 x. */
  private fun absoluteLeft(b: Bounds): Int =
    if (params.gravity and Gravity.HORIZONTAL_GRAVITY_MASK == Gravity.RIGHT) b.w - params.x - pill.measuredWidth else params.x

  private inner class DragTouch : View.OnTouchListener {
    private val slop = ViewConfiguration.get(windowCtx).scaledTouchSlop
    private val longPress = ViewConfiguration.getLongPressTimeout().toLong()
    private var downX = 0f
    private var downY = 0f
    private var downAt = 0L
    private var startLeft = 0
    private var startTop = 0
    private var dragging = false
    private var snapAnim: ValueAnimator? = null

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouch(v: View, e: MotionEvent): Boolean {
      when (e.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          snapAnim?.cancel()
          downX = e.rawX; downY = e.rawY; downAt = SystemClock.uptimeMillis()
          startLeft = absoluteLeft(bounds()); startTop = params.y; dragging = false
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = e.rawX - downX
          val dy = e.rawY - downY
          if (!dragging && (kotlin.math.abs(dx) > slop || kotlin.math.abs(dy) > slop)) {
            dragging = true
            params.gravity = Gravity.TOP or Gravity.LEFT
          }
          if (dragging) {
            params.x = startLeft + dx.toInt()
            params.y = startTop + dy.toInt()
            runCatching { wm.updateViewLayout(root, params) }
          }
        }
        MotionEvent.ACTION_UP -> {
          if (dragging) snap()
          else if (OverlayGeometry.isTap(e.rawX - downX, e.rawY - downY, slop, SystemClock.uptimeMillis() - downAt, longPress)) {
            v.performClick()
            expand()
          }
        }
        MotionEvent.ACTION_CANCEL -> if (dragging) snap()
      }
      return true
    }

    private fun snap() {
      dragging = false
      val b = bounds()
      val w = pill.measuredWidth
      val h = pill.measuredHeight
      val newEdge = OverlayGeometry.snapEdge(params.x + w / 2, b)
      val targetLeft = if (newEdge == Edge.LEFT) sideInset(b, Edge.LEFT) else b.w - sideInset(b, Edge.RIGHT) - w
      val targetY = OverlayGeometry.clampY(params.y, b, h, theme.dpi(OverlayTheme.EDGE_GAP_DP))
      val fromX = params.x
      val fromY = params.y
      fun finish() {
        edge = newEdge
        yFrac = OverlayGeometry.fracFromY(targetY, b, h, theme.dpi(OverlayTheme.EDGE_GAP_DP))
        LiveStatusPrefs.writePos(service, bucket(), if (edge == Edge.LEFT) "left" else "right", yFrac)
        applyPosition()
        runCatching { wm.updateViewLayout(root, params) }
        Log.i(TAG, "pill snapped edge=$edge y=$yFrac")
      }
      if (!animationsOn()) { finish(); return }
      snapAnim = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = OverlayTheme.SNAP_MS
        addUpdateListener {
          val f = it.animatedFraction
          params.x = (fromX + (targetLeft - fromX) * f).toInt()
          params.y = (fromY + (targetY - fromY) * f).toInt()
          runCatching { wm.updateViewLayout(root, params) }
        }
        addListener(object : android.animation.AnimatorListenerAdapter() {
          override fun onAnimationEnd(animation: android.animation.Animator) = finish()
        })
        start()
      }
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
    pill.visibility = View.INVISIBLE
    p.expand(snapshot, freshness, b, pill.pillFrame(), edge, windowCtx.resources.configuration.smallestScreenWidthDp)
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
    pw.println("ls.pill.edge=$edge")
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
