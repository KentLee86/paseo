package sh.paseo.livestatus.overlay

import android.animation.ValueAnimator
import android.app.KeyguardManager
import android.app.Service
import android.content.Context
import android.content.res.Configuration
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.Display
import android.view.View
import android.view.ViewTreeObserver
import android.view.WindowManager
import io.github.kentlee86.floatingoverlay.android.EdgeStashAnimator
import io.github.kentlee86.floatingoverlay.android.EdgeStashContainer
import io.github.kentlee86.floatingoverlay.android.EdgeStashTouchController
import io.github.kentlee86.floatingoverlay.android.OverlayWindowSupport
import io.github.kentlee86.floatingoverlay.core.EdgeStashConfig
import io.github.kentlee86.floatingoverlay.core.OverlayBounds
import io.github.kentlee86.floatingoverlay.core.OverlayEdge
import io.github.kentlee86.floatingoverlay.core.OverlayGeometry as SharedGeometry
import io.github.kentlee86.floatingoverlay.core.OverlayState
import io.github.kentlee86.floatingoverlay.core.StashStyle
import java.io.PrintWriter
import kotlin.math.roundToInt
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
  private val container = EdgeStashContainer(windowCtx, pill, stashConfig())
  private val animator = EdgeStashAnimator(windowCtx)
  private val params = OverlayWindowSupport.createOverlayLayoutParams("PaseoStatusPill")

  private var panel: PanelController? = null
  private var pillAttached = false
  private var snapshot: StatusSnapshot = StatusStore.current(service)
  private var freshness: Freshness = StatusStore.freshness(service)
  private var overlayState = OverlayState(xFrac = 1f, yFrac = 0.3f, stashedEdge = null)
  private var stashStyle = StashStyle.PEEK
  private var touching = false
  private var lastReason = ""
  private var pulseStarts = 0
  private var lastPulseKey: String? = null
  private var lastPulseDecision = 0
  private var lastPulseAt = 0L

  private val changes = ChangeDetector()
  /** 숨긴 창을 잠깐 꺼내 보이는 움직임. 그동안에도 저장된 [overlayState] 는 숨김 그대로다. */
  private val reveal = StashReveal(::animationsOn, onProgress = ::onRevealProgress, onHidden = { clearReveal("hidden") })
  private var revealLine: String? = null
  /** 숨은 자리와 다 나온 자리의 창 x. [applyPosition] 이 지금 폭으로 계산한다. */
  private var revealFromX = 0
  private var revealToX = 0
  private var revealStarts = 0

  private val touchController = EdgeStashTouchController(
    context = windowCtx,
    animator = animator,
    readBounds = ::overlayBounds,
    readConfig = ::stashConfig,
    readState = ::shownState,
    readStashStyle = { stashStyle },
    canStash = { true },
    getWindowX = { params.x },
    getWindowY = { params.y },
    getWindowWidth = { container.measuredWidth },
    getWindowHeight = { container.measuredHeight },
    setWindowPosition = { x, y ->
      params.x = x
      params.y = y
      updateWindow()
    },
    onStateChanged = { next ->
      // 나온 창을 손으로 옮기면 놓은 자리가 새 자리다.
      if (reveal.active) clearReveal("moved")
      overlayState = next
      LiveStatusPrefs.writeOverlayState(service, bucket(), next)
      Log.i(TAG, "pill state x=${next.xFrac} y=${next.yFrac} stashed=${next.stashedEdge?.storageValue ?: "none"}")
    },
    onTapUnstashed = ::expand,
    onVisualModeChanged = { edge, style ->
      container.setStashVisual(edge, style)
      measureContainer()
    },
    onTouchingChanged = ::setTouching,
  )

  init {
    container.onConfigurationChangedCallback = ::onDisplayChanged
    pill.setOnTouchListener(touchController)
    container.setOnTouchListener(touchController)
    container.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> applyGestureExclusion() }
    loadState()
  }

  private fun stashConfig(): EdgeStashConfig = EdgeStashConfig.defaults(
    density = theme.density,
    verticalMarginDp = OverlayTheme.EDGE_GAP_DP,
    peekWidthDp = 24f,
    handleWidthDp = 24f,
    handleHeightDp = 52f,
    contentInsetLeftDp = OverlayTheme.WINDOW_MARGIN_DP,
    contentInsetRightDp = OverlayTheme.WINDOW_MARGIN_DP,
  )

  // ---------- 상태 ----------

  override fun onSnapshot(ctx: Context, s: StatusSnapshot) {
    val prev = pill.model
    snapshot = s
    freshness = StatusStore.freshness(ctx)
    val config = LiveStatusPrefs.read(ctx)
    val change = changes.next(s, freshness, RevealMode.of(config.overlayReveal) ?: RevealMode.ALL)
    val revealing = change != null && canReveal()
    if (revealing) openReveal(change!!)
    val m = bindPill()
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
    if (revealing) reveal.play(config.overlayRevealSeconds * 1000L)
    panel?.bind(s, freshness)
    scheduleStaleTick(m)
  }

  private fun bindPill(): PillModel {
    val lastLive = StatusStore.lastLiveAtWallClock(service)
    val staleMs = if (lastLive > 0) System.currentTimeMillis() - lastLive else 0L
    pill.maxPillWidthPx = maxPillWidth(bounds())
    val m = pillModel(snapshot, freshness, staleMs, PillStrings.KO).withChange(revealLine)
    pill.bind(m)
    updateHandleColors(m)
    return m
  }

  private fun updateHandleColors(m: PillModel) {
    val accent = when (m.mode) {
      PillMode.DECISION -> theme.decide
      PillMode.NORMAL -> theme.review
      PillMode.CLEAR -> if (m.running > 0) theme.running else theme.dim
      PillMode.STALE -> theme.dim
    }
    container.setHandleStyle(
      accentColor = accent,
      surfaceColor = theme.panel,
      borderColor = theme.line,
      chevronColor = theme.ink,
    )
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
    stashStyle = StashStyle.fromStorageValue(LiveStatusPrefs.read(service).overlayStashStyle)
    params.alpha = windowAlpha()
    val show = shouldShow()
    if (show && !pillAttached) attachPill()
    else if (!show && pillAttached) detachPill()
    else if (show) {
      container.setConfig(stashConfig())
      if (reveal.active && LiveStatusPrefs.read(service).overlayReveal == RevealMode.OFF.storageValue) clearReveal("off")
      container.setStashVisual(shownState().stashedEdge, stashStyle)
      if (!touchController.isDragging) applyPosition()
      updateWindow()
      if (reason == "screen_on") maybeStartPulse()
    }
    Log.i(TAG, "pill visible=$pillAttached reason=$reason stashed=${overlayState.stashedEdge?.storageValue ?: "none"} style=${stashStyle.storageValue}")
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
      stashStyle = StashStyle.fromStorageValue(LiveStatusPrefs.read(service).overlayStashStyle)
      val m = pill.model ?: pillModel(snapshot, freshness, 0, PillStrings.KO)
      pill.bind(m)
      updateHandleColors(m)
      container.setConfig(stashConfig())
      container.setStashVisual(overlayState.stashedEdge, stashStyle)
      applyPosition()
      wm.addView(container, params)
      pillAttached = true
      maybeStartPulse()
      scheduleStaleTick(m)
    } catch (e: Exception) {
      Log.w(TAG, "pill_attach_failed ${e.javaClass.simpleName}: ${e.message}")
      pillAttached = false
    }
  }

  private fun detachPill() {
    panel?.collapse(animate = false)
    pill.stopPulse()
    touchController.cancelActiveDrag()
    touching = false
    main.removeCallbacks(staleTick)
    runCatching { wm.removeViewImmediate(container) }
    pillAttached = false
    if (reveal.active) clearReveal("detached")
  }

  fun runAfterFirstDraw(block: () -> Unit) {
    if (!pillAttached) return
    val vto = container.viewTreeObserver
    vto.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
      override fun onPreDraw(): Boolean {
        container.viewTreeObserver.removeOnPreDrawListener(this)
        main.post(block)
        return true
      }
    })
    container.invalidate()
  }

  fun onDisplayChanged() {
    panel?.collapse(animate = false)
    touchController.cancelActiveDrag()
    if (reveal.active) clearReveal("display")
    loadState()
    if (pillAttached) {
      pill.maxPillWidthPx = maxPillWidth(bounds())
      pill.model?.let { pill.bind(it) }
      container.setConfig(stashConfig())
      container.setStashVisual(overlayState.stashedEdge, stashStyle)
      applyPosition()
      updateWindow()
    }
  }

  private fun relayout() {
    if (touchController.isDragging) measureContainer() else applyPosition()
    updateWindow()
  }

  private fun measureContainer() {
    val spec = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
    container.measure(spec, spec)
  }

  private fun overlayBounds(): OverlayBounds = OverlayWindowSupport.readOverlayBounds(wm, windowCtx)

  internal fun bounds(): Bounds {
    val b = overlayBounds()
    return Bounds(b.width, b.height, b.insetTop, b.insetBottom, b.insetLeft, b.insetRight)
  }

  private fun maxPillWidth(b: Bounds) = minOf(
    (b.w * OverlayTheme.MAX_WIDTH_FRAC).toInt(),
    theme.dpi(if (reveal.active) OverlayTheme.REVEAL_WIDTH_DP else OverlayTheme.MAX_WIDTH_DP),
  )

  private fun bucket(): String {
    val cfg = windowCtx.resources.configuration
    return OverlayGeometry.bucket(cfg.smallestScreenWidthDp, cfg.orientation == Configuration.ORIENTATION_LANDSCAPE)
  }

  private fun loadState() {
    overlayState = LiveStatusPrefs.readOverlayState(service, bucket()) ?: OverlayState(xFrac = 1f, yFrac = 0.3f, stashedEdge = null)
    stashStyle = StashStyle.fromStorageValue(LiveStatusPrefs.read(service).overlayStashStyle)
  }

  private fun applyPosition() {
    val b = overlayBounds()
    val cfg = stashConfig()
    val shown = shownState()
    container.setStashVisual(shown.stashedEdge, stashStyle)
    measureContainer()
    val width = container.measuredWidth
    params.x = SharedGeometry.resolveX(shown, b, width, stashStyle, cfg)
    params.y = SharedGeometry.resolveY(shown, b, container.measuredHeight, cfg)
    val edge = overlayState.stashedEdge
    if (reveal.active && edge != null) {
      // 손잡이 모양도 본체 24dp 가 보이는 자리에서 출발한다. 손잡이와 폭이 같아 이어져 보인다.
      revealFromX = SharedGeometry.stashedX(edge, b, width, StashStyle.PEEK, cfg)
      revealToX = params.x
      params.x = revealX(reveal.progress)
    }
  }

  // ---------- 숨긴 창 잠깐 꺼내기 ----------

  /** 지금 화면에 보이는 상태. 잠깐 나와 있으면 그쪽 끝에 놓인 보통 창과 같아서 탭하면 목록이 열리고 끌면 옮겨진다. */
  private fun shownState(): OverlayState = if (reveal.active) SharedGeometry.unstashState(overlayState) else overlayState

  private fun canReveal(): Boolean =
    pillAttached && overlayState.isStashed && !touching && panel?.visible != true

  private fun openReveal(change: StatusChange) {
    revealLine = change.headline(PillStrings.KO)
    if (reveal.active) return
    reveal.open()
    revealStarts++
    Log.i(TAG, "pill reveal group=${change.item.group} gone=${change.gone}")
  }

  private fun onRevealProgress(p: Float) {
    params.x = revealX(p)
    runCatching { wm.updateViewLayout(container, params) }
  }

  private fun revealX(p: Float): Int = (revealFromX + (revealToX - revealFromX) * p).roundToInt()

  private fun clearReveal(reason: String) {
    reveal.cancel()
    revealLine = null
    Log.i(TAG, "pill reveal end reason=$reason")
    bindPill()
    if (!pillAttached) return
    if (reason == "moved") measureContainer() else relayout()
  }

  private fun holdReveal(ms: Long) {
    if (reveal.active) reveal.play(ms)
  }

  /** 손을 대고 있는 동안은 설정과 관계없이 또렷하게 보인다. */
  private fun windowAlpha(): Float = if (touching) 1f else LiveStatusPrefs.read(service).overlayOpacity / 100f

  private fun setTouching(on: Boolean) {
    touching = on
    params.alpha = windowAlpha()
    updateWindow()
    if (on) reveal.pause() else holdReveal(LiveStatusPrefs.read(service).overlayRevealSeconds * 1000L)
  }

  private fun applyGestureExclusion() {
    if (!pillAttached) return
    OverlayWindowSupport.applyVisibleGestureExclusion(container, params.x, params.y, overlayBounds())
  }

  private fun updateWindow() {
    if (pillAttached) {
      runCatching { wm.updateViewLayout(container, params) }
      applyGestureExclusion()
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
    val side = OverlayGeometry.sideOf(params.x + container.measuredWidth / 2, b)
    reveal.pause()
    pill.visibility = View.INVISIBLE
    p.expand(snapshot, freshness, b, pill.pillFrame(), side, windowCtx.resources.configuration.smallestScreenWidthDp)
  }

  private fun onPanelClosed() {
    pill.visibility = View.VISIBLE
    holdReveal(AFTER_PANEL_MS)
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
    pw.println("ls.pill.x=${params.x}")
    pw.println("ls.pill.y=${params.y}")
    pw.println("ls.pill.w=${container.measuredWidth}")
    pw.println("ls.pill.h=${container.measuredHeight}")
    pw.println("ls.pill.xFrac=${overlayState.xFrac}")
    pw.println("ls.pill.alpha=${params.alpha}")
    pw.println("ls.pill.yFrac=${overlayState.yFrac}")
    pw.println("ls.pill.stashed=${overlayState.stashedEdge?.storageValue ?: "none"}")
    pw.println("ls.pill.stashStyle=${stashStyle.storageValue}")
    pw.println("ls.reveal.phase=${reveal.phase}")
    pw.println("ls.reveal.progress=${reveal.progress}")
    pw.println("ls.reveal.starts=$revealStarts")
    pw.println("ls.reveal.move=${reveal.frames}f/${reveal.movedMs}ms")
    if (Build.VERSION.SDK_INT >= 33) pw.println("ls.animatorScale=${ValueAnimator.getDurationScale()}")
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

  private companion object {
    /** 나온 창에서 연 목록을 닫은 뒤 다시 들어가기까지. */
    const val AFTER_PANEL_MS = 800L
  }
}
