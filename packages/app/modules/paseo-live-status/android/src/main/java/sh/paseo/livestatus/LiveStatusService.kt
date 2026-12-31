package sh.paseo.livestatus

import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.content.res.Resources
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import java.io.FileDescriptor
import java.io.PrintWriter
import sh.paseo.livestatus.overlay.OverlaySurface
import sh.paseo.livestatus.push.ChannelHealth
import sh.paseo.livestatus.push.MergeConfig
import sh.paseo.livestatus.push.NtfyChannel
import sh.paseo.livestatus.push.MainScheduler
import sh.paseo.livestatus.push.NtfyEvent
import sh.paseo.livestatus.push.OkHttpStream
import sh.paseo.livestatus.push.SystemClocks
import sh.paseo.livestatus.push.PushWatch
import sh.paseo.livestatus.push.ChannelState
import sh.paseo.livestatus.push.PushMerge
import sh.paseo.livestatus.push.WatchConfig
import sh.paseo.livestatus.push.WatchRule

/** 상시 표시 FGS(specialUse). 스냅샷을 표면에 나눠 주고 화면·망 상태에 따라 JS 태스크를 연다·닫는다. */
class LiveStatusService : Service() {
  companion object {
    @Volatile var instance: LiveStatusService? = null
      private set
    val isRunning: Boolean get() = instance != null
    const val TAG = "PaseoLiveStatus"
  }

  private val main = Handler(Looper.getMainLooper())
  private lateinit var overlay: OverlaySurface
  private val lockSurfaces: List<StatusSurface> = listOf(NotificationSurface, WidgetSurface)
  private val throttle = FanoutThrottle(minIntervalMs = 300) { SystemClock.elapsedRealtime() }
  private var fgStarted = false
  private var lastNight = Resources.getSystem().configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
  private var lastFontScale = Resources.getSystem().configuration.fontScale
  private var fgDeniedReason: String? = null
  private var lastLockContent: StatusSnapshot? = null
  private var fanouts = 0
  private val storeListener: (StatusSnapshot) -> Unit = { requestFanout() }
  private val power by lazy { getSystemService(PowerManager::class.java) }
  private var screenReceiver: BroadcastReceiver? = null
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  @Volatile private var currentNetwork: Network? = null

  // ---------- push(2단계) ----------
  @Volatile private var channel: NtfyChannel? = null
  @Volatile private var watchCfg = WatchConfig()
  private val pushWake by lazy { power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Paseo:livestatus-push").apply { setReferenceCounted(false) } }
  private var lastLockFresh: Freshness? = null
  @Volatile private var pushWl = 0
  @Volatile private var pushAccepted = 0
  @Volatile private var pushRejected = 0
  private val watch by lazy { PushWatch(this) }
  private val watchWake by lazy { power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Paseo:livestatus-watch").apply { setReferenceCounted(false) } }
  private val fallbackWake by lazy { power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Paseo:livestatus-fallback").apply { setReferenceCounted(false) } }
  private var lastFallbackAt = 0L
  private var fallbackFails = 0
  private var watchRuns = 0
  private var watchLast = "-"
  private var fallbackRuns = 0
  private var fallbackOk = 0
  private var fallbackFail = 0
  private var fallbackLast = "-"
  private val pushListener = object : NtfyChannel.Listener {
    override fun onHostSummary(e: NtfyEvent, replay: Boolean) = onPushMessage(e, replay)
    override fun onHealth(h: ChannelHealth, reason: String) {
      val freshChanged = StatusStore.setChannelHealth(this@LiveStatusService, h)
      if (freshChanged) holdPushWake("health")
    }
  }

  override fun onCreate() {
    super.onCreate()
    instance = this
    StatusNotification.ensureChannel(this)
    overlay = OverlaySurface(this)
    StatusStore.addListener(storeListener)
    registerScreenReceiver()
    registerNetworkCallback()
    DebugInject.ensureRegistered(applicationContext)
    applyPushConfig("create")
    Log.i(TAG, "service create")
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val sticky = intent == null
    if (!LiveStatusPrefs.read(this).enabled) {
      // startForegroundService 로 시작됐으면 꺼져 있어도 startForeground 를 먼저 불러야 한다.
      if (!fgStarted) tryStartForeground()
      Log.i(TAG, "service start ignored: disabled")
      stopSelf()
      return START_NOT_STICKY
    }
    // 1) 알약 창을 먼저 올린다(Android 15: 보이는 오버레이가 있으면 백그라운드 FGS 시작 예외). 2) FGS.
    overlay.sync(if (sticky) "sticky_start" else "start")
    if (!fgStarted && !tryStartForeground()) overlay.runAfterFirstDraw { if (!fgStarted) tryStartForeground() }
    Log.i(TAG, "service start sticky=$sticky fgs=$fgStarted")
    syncKeepAlive("service_start")
    fanoutNow()
    return START_STICKY
  }

  private fun tryStartForeground(): Boolean = try {
    val p = StatusNotification.presentation(this, StatusStore.current(this))
    val n = StatusNotification.build(this, p, alert = false)
    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(StatusNotification.NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    } else {
      startForeground(StatusNotification.NOTIFICATION_ID, n)
    }
    NotificationSurface.noteStartForeground(p)
    fgStarted = true
    fgDeniedReason = null
    true
  } catch (e: Exception) {
    fgDeniedReason = e.javaClass.simpleName
    Log.w(TAG, "fgs_start_denied ${e.javaClass.simpleName}: ${e.message}")
    false
  }

  /** 설정·전면 여부·권한이 바뀌었을 때 Controller 가 부른다. */
  fun sync(reason: String) {
    // Expo 의 OnActivityEnters* 와 JS Function 은 메인이 아닌 스레드에서 부른다. 창 조작을 거기서 하면
    // removeViewImmediate 가 조용히 실패해 창이 남고 다음 addView 가 "already added" 로 실패했다(API 34 VM 확인).
    if (Looper.myLooper() != Looper.getMainLooper()) {
      main.post { sync(reason) }
      return
    }
    Log.i(TAG, "sync reason=$reason")
    overlay.sync(reason)
    syncKeepAlive(reason)
    requestFanout()
  }

  private fun syncKeepAlive(reason: String) {
    if (power.isInteractive) {
      JsKeepAlive.start()
      JsBridge.emitWake(reason.takeIf { it in setOf("screen_on", "user_present", "network") } ?: "service_start")
    } else {
      JsKeepAlive.stop()
    }
  }

  private fun onScreen(action: String?) {
    when (action) {
      Intent.ACTION_SCREEN_OFF -> {
        JsKeepAlive.stop()
        channel?.interactive = false
        if (StatusStore.pushEnabled) watch.arm(watchCfg.triggerMs, "screen_off")
        overlay.sync("screen_off")
        Log.i(TAG, "screen off")
      }
      Intent.ACTION_SCREEN_ON -> {
        StatusStore.noteWake(this)
        JsKeepAlive.start()
        JsBridge.emitWake("screen_on")
        watch.cancel("screen_on")
        channel?.let { ch ->
          ch.interactive = true
          if (WatchRule.channelDead(SystemClock.elapsedRealtime(), ch.health(), watchCfg.keepaliveMs)) ch.reconnectNow("screen_on")
        }
        overlay.sync("screen_on")
        Log.i(TAG, "screen on")
      }
      Intent.ACTION_USER_PRESENT -> {
        JsBridge.emitWake("user_present")
        overlay.sync("user_present")
        Log.i(TAG, "user present")
      }
    }
    requestFanout()
  }

  private fun registerScreenReceiver() {
    val r = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) = onScreen(intent.action)
    }
    val f = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_ON)
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(Intent.ACTION_USER_PRESENT)
    }
    // USER_PRESENT 는 system_server 가 아니라 SystemUI(uid 10168 등)가 보낸다. NOT_EXPORTED 로 등록하면 받지 못한다
    // (API 34 VM 에서 broadcasts history 로 확인). 세 방송 모두 보호 방송이라 다른 앱이 보낼 수 없다.
    ContextCompat.registerReceiver(this, r, f, ContextCompat.RECEIVER_EXPORTED)
    screenReceiver = r
  }

  private fun registerNetworkCallback() {
    val cm = getSystemService(ConnectivityManager::class.java) ?: return
    currentNetwork = cm.activeNetwork
    val cb = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        // 등록 직후 현재 망에 대해 한 번 불린다. 망이 바뀌었을 때만 깨운다.
        if (network == currentNetwork) return
        currentNetwork = network
        main.post {
          Log.i(TAG, "network available")
          if (power.isInteractive) JsBridge.emitWake("network")
          channel?.reconnectNow("network")
        }
      }
      override fun onLost(network: Network) {
        if (network == currentNetwork) currentNetwork = null
      }
    }
    runCatching { cm.registerDefaultNetworkCallback(cb) }
      .onSuccess { networkCallback = cb }
      .onFailure { Log.w(TAG, "network_callback_failed ${it.javaClass.simpleName}") }
  }

  private val fanout = Runnable { fanoutNow() }
  private val freshnessCheck = Runnable { StatusStore.checkFreshness(this) }

  private fun requestFanout() {
    val d = throttle.delayMs()
    main.removeCallbacks(fanout)
    if (d == 0L) fanoutNow() else main.postDelayed(fanout, d)
  }

  private fun fanoutNow() {
    throttle.mark()
    fanouts++
    val s = StatusStore.current(this)
    val fresh = StatusStore.freshness(this)
    val interactive = power.isInteractive
    // 통합 지침 3: 화면이 꺼진 동안에는 내용이 바뀐 때만 잠금 화면 표면을 다시 그린다(STALE 전환만으로는 그리지 않는다).
    // push 가 켜져 있으면 화면 꺼짐 중의 freshness 전환은 실제 끊김·복구라 그것도 다시 그린다(plan 4.4).
    val lockRedraw = interactive || lastLockContent?.sameContent(s) != true ||
      (StatusStore.pushEnabled && fresh != lastLockFresh)
    runCatching { overlay.onSnapshot(this, s) }.onFailure { Log.w(TAG, "overlay_failed", it) }
    Log.i(TAG, "fanout counts=${s.counts.decision}/${s.counts.review}/${s.counts.running} fresh=$fresh interactive=$interactive lock=$lockRedraw reason=${StatusStore.lastReason}")
    if (lockRedraw) {
      lastLockContent = s
      lastLockFresh = fresh
      lockSurfaces.forEach { surface -> runCatching { surface.onSnapshot(this, s) }.onFailure { Log.w(TAG, "surface_failed", it) } }
    }
    scheduleFreshnessCheck()
  }

  private fun scheduleFreshnessCheck() {
    main.removeCallbacks(freshnessCheck)
    val next = StatusStore.nextTransitionAt(this) ?: return
    main.postDelayed(freshnessCheck, (next - SystemClock.elapsedRealtime()).coerceAtLeast(0L) + 50L)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    overlay.onDisplayChanged()
    // 위젯·알림에 넘긴 색과 항목 줄 수는 그릴 때의 다크·라이트, 글꼴 배율로 정해진다. 둘 중 하나가 바뀌면 다시 그린다.
    val night = newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK
    if (night != lastNight || newConfig.fontScale != lastFontScale) {
      WidgetSurface.renderNow(this, null)
      NotificationSurface.refreshIfPosted(this)
    }
    lastNight = night
    lastFontScale = newConfig.fontScale
  }

  override fun onDestroy() {
    Log.i(TAG, "service destroy")
    instance = null
    StatusStore.removeListener(storeListener)
    JsKeepAlive.stop()
    channel?.stop()
    channel = null
    watch.cancel("destroy")
    listOf(pushWake, watchWake, fallbackWake).forEach { if (it.isHeld) runCatching { it.release() } }
    overlay.destroy()
    screenReceiver?.let { runCatching { unregisterReceiver(it) } }
    networkCallback?.let { cb -> runCatching { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) } }
    main.removeCallbacksAndMessages(null)
    if (fgStarted) stopForeground(STOP_FOREGROUND_REMOVE)
    NotificationSurface.reset(this)
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  /** `adb shell dumpsys activity service <pkg>/sh.paseo.livestatus.LiveStatusService`. 제목·본문은 찍지 않는다. */
  override fun dump(fd: FileDescriptor, pw: PrintWriter, args: Array<out String>) {
    val s = StatusStore.current(this)
    pw.println("ls.fgs=$fgStarted")
    fgDeniedReason?.let { pw.println("ls.fgsDenied=$it") }
    pw.println("ls.fresh=${StatusStore.freshness(this)}")
    pw.println("ls.counts=${s.counts.decision}/${s.counts.review}/${s.counts.running}")
    pw.println("ls.items=${s.items.size}")
    pw.println("ls.hold=${StatusStore.holding}")
    pw.println("ls.interactive=${power.isInteractive}")
    pw.println("ls.keepAlive=${JsKeepAlive.active}")
    pw.println("ls.jsReady=${JsBridge.jsReady}")
    pw.println("ls.wakes=${JsBridge.wakesSent}")
    pw.println("ls.fanouts=$fanouts")
    StatusStore.jsReceipts.dumpLines(SystemClock.elapsedRealtime()).forEach(pw::println)
    pw.println("ls.notify.posts=${NotificationSurface.posts}")
    pw.println("ls.notify.style=${NotificationSurface.lastPostedStyle}")
    pw.println("ls.notify.expandable=${NotificationSurface.lastPostedExpandable}")
    pw.println("ls.notify.rows=${NotificationSurface.lastPostedRowCount}")
    overlay.dump(pw)
    pw.println("ls.lock=${LockBridge.state(this)}")
    dumpPush(pw)
  }

  // ---------- push(2단계) ----------

  /** push 설정을 읽어 병합 모드·채널을 맞춘다. DebugInject(pushConfig·watchConfig)도 부른다. */
  fun applyPushConfig(reason: String) {
    if (Looper.myLooper() != Looper.getMainLooper()) {
      main.post { applyPushConfig(reason) }
      return
    }
    val cfg = LiveStatusPrefs.readPush(this)
    watchCfg = LiveStatusPrefs.readWatch(this)
    channel?.let { it.stop(keepCursor = it.sameTarget(cfg)) }
    channel = null
    StatusStore.setPushEnabled(this, cfg != null, mergeConfig())
    if (cfg != null) {
      val cursor = object : NtfyChannel.Cursor {
        override fun read() = LiveStatusPrefs.readCursor(this@LiveStatusService)
        override fun write(id: String, wall: Long) = LiveStatusPrefs.writeCursor(this@LiveStatusService, id, wall)
      }
      channel = NtfyChannel(cfg, cursor, pushListener, OkHttpStream, MainScheduler, SystemClocks, log = { Log.i(TAG, it) }).also {
        it.interactive = power.isInteractive
        it.start()
      }
    }
    if (cfg == null) watch.cancel("push_off") else if (!power.isInteractive) watch.arm(watchCfg.triggerMs, "push_config")
    Log.i(TAG, "push config reason=$reason enabled=${cfg != null} keepalive=${watchCfg.keepaliveMs}")
    requestFanout()
  }

  /** 시험 덮어쓰기만 바뀌었을 때(채널은 그대로). */
  fun applyWatchConfig(): WatchConfig {
    watchCfg = LiveStatusPrefs.readWatch(this)
    StatusStore.setMergeConfig(this, mergeConfig())
    if (StatusStore.pushEnabled && !power.isInteractive) watch.arm(watchCfg.triggerMs, "watch_config")
    return watchCfg
  }

  /**
   * 감시 알람(plan 4.5): 채널 생존을 소급 판정하고, STALE host 가 있으면 폴백한다. 화면이 꺼져 있으면 다시 건다.
   * 메인 스레드에서 처리한다. 반환값은 판정 요약(watchNow 결과).
   */
  fun onWatchAlarm(reason: String): String {
    if (Looper.myLooper() != Looper.getMainLooper()) {
      main.post { onWatchAlarm(reason) }
      return "posted"
    }
    if (!StatusStore.pushEnabled) return "push=off"
    runCatching { watchWake.acquire(5_000) }
    watchRuns++
    val now = SystemClock.elapsedRealtime()
    var dead = false
    channel?.let { ch ->
      val h = ch.health()
      if (WatchRule.channelDead(now, h, watchCfg.keepaliveMs)) {
        dead = true
        // 깨어 있지 않던 동안 죽었으면 마지막 프레임 + 3K + 30s 부터 끊긴 것으로 소급한다.
        ch.markDownSince(h.lastFrameElapsed + WatchRule.deadAfter(watchCfg.keepaliveMs))
        StatusStore.setChannelHealth(this, ch.health())
        ch.reconnectNow("watch")
      } else if (h.state == ChannelState.BACKOFF) {
        ch.reconnectNow("watch")
      }
    }
    StatusStore.checkFreshness(this)
    val stale = StatusStore.mergeView(this).hosts.filter { it.fresh == Freshness.STALE }.map { it.serverId }
    val interactive = power.isInteractive
    val jsAvailable = JsBridge.jsReady && JsBridge.reactContext() != null
    val running = JsOneShot.runningId != null
    val due = WatchRule.fallbackDue(now, interactive, jsAvailable, running, stale, lastFallbackAt, fallbackFails, watchCfg.fallbackGapMs)
    val fb = when {
      due -> startFallback("watch", stale)
      interactive -> "skip:interactive"
      stale.isEmpty() -> "skip:no_stale"
      !jsAvailable -> "skip:no_js"
      running -> "skip:running"
      else -> "skip:gap"
    }
    if (!interactive) watch.arm(watchCfg.triggerMs, "watch")
    val state = channel?.health()?.state
    watchLast = "reason=$reason dead=$dead state=$state stale=$stale fallback=$fb"
    Log.i(TAG, "watch $watchLast")
    return "dead=$dead state=$state stale=$stale fallback=$fb"
  }

  /** 시험: stale 여부와 무관하게 전체 host 로 폴백 한 번. */
  fun fallbackNow(): String {
    if (Looper.myLooper() != Looper.getMainLooper()) {
      main.post { fallbackNow() }
      return "posted"
    }
    val ids = StatusStore.mergeView(this).hosts.map { it.serverId }
    return startFallback("debug", ids)
  }

  private fun startFallback(reason: String, ids: List<String>): String {
    val start = SystemClock.elapsedRealtime()
    runCatching { fallbackWake.acquire(20_000) }
    Log.i(TAG, "fallback start reason=$reason hosts=$ids")
    val r = JsOneShot.start(if (reason == "debug") "debug" else "watch", ids) { ms -> main.post { finishFallback(start, ids, ms) } }
    if (r == "started") {
      fallbackRuns++
      lastFallbackAt = start
    } else {
      if (fallbackWake.isHeld) runCatching { fallbackWake.release() }
      fallbackLast = r
      Log.i(TAG, "fallback done ms=0 result=$r")
    }
    return r
  }

  private fun finishFallback(start: Long, ids: List<String>, ms: Long) {
    val gotJs = StatusStore.jsReceivedAt > start
    val ok = gotJs && ids.all { StatusStore.jsHostOnline(this, it) }
    if (ok) { fallbackOk++; fallbackFails = 0 } else { fallbackFail++; fallbackFails++ }
    fallbackLast = if (ok) "ok" else if (!gotJs) "fail(no_snapshot)" else "fail(offline)"
    Log.i(TAG, "fallback done ms=$ms result=$fallbackLast fails=$fallbackFails")
    if (fallbackWake.isHeld) runCatching { fallbackWake.release() }
    StatusStore.checkFreshness(this)
  }

  private fun mergeConfig() = MergeConfig(hostStaleMs = watchCfg.hostStaleMs, channelStaleMs = watchCfg.channelStaleMs)

  fun pushPause(ms: Long): String {
    val ch = channel ?: return "push=off"
    ch.pause(ms)
    return "paused ms=$ms"
  }

  private fun onPushMessage(e: NtfyEvent, replay: Boolean) {
    val s = e.summary
    val r = StatusStore.acceptPush(this, s, e.message, e.id)
    if (r.decision == PushMerge.Decision.ACCEPT) pushAccepted++ else pushRejected++
    Log.i(
      TAG,
      "push msg sid=${s?.sid} boot=${s?.boot} seq=${s?.seq} at=${s?.at} hb=${s?.hb} off=${s?.off} id=${e.id} " +
        "accept=${r.decision} replay=$replay content=${r.contentChanged} fresh=${r.freshnessChanged}",
    )
    if (r.contentChanged || r.freshnessChanged) holdPushWake("msg")
  }

  /** 화면이 꺼져 있을 때 표면 속도 제한(300ms)·알림 합치기(1초)가 끝나도록 3초 잡는다(plan 4.4). */
  private fun holdPushWake(why: String) {
    if (power.isInteractive) return
    runCatching { pushWake.acquire(3_000) }.onSuccess { pushWl++; Log.i(TAG, "push wakelock why=$why") }
  }

  fun pushStatus(): String {
    val ch = channel ?: return "push=off"
    val h = ch.health()
    val now = SystemClock.elapsedRealtime()
    return "state=${h.state} lastFrameAgo=${if (h.lastFrameElapsed > 0) (now - h.lastFrameElapsed) / 1000 else -1}s " +
      "frames=${h.frames} msgs=${h.messages} accepted=$pushAccepted rejected=$pushRejected replayed=${h.replayed} " +
      "reconnects=${h.reconnects} wl=$pushWl lastId=${ch.lastId()} hosts=[${hostLines().joinToString(" ")}] " +
      "fresh=${StatusStore.freshness(this)}"
  }

  private fun hostLines(): List<String> {
    val now = SystemClock.elapsedRealtime()
    val view = StatusStore.mergeView(this)
    val push = StatusStore.pushHosts()
    return view.hosts.map { v ->
      val p = push[v.serverId]
      val tail = if (p != null) "${p.summary.boot}:${p.summary.seq} age=${(now - p.receivedElapsed) / 1000}s" else "-"
      "${v.serverId}:$tail src=${v.source.name.lowercase()} fresh=${v.fresh} c=${v.counts.decision}/${v.counts.review}/${v.counts.running}"
    }
  }

  /** 채널 상태 이름. 채널이 없으면 OFF(JS getPushConfig 의 state). */
  fun pushState(): String = channel?.health()?.state?.name ?: ChannelState.OFF.name

  private fun dumpPush(pw: PrintWriter) {
    val ch = channel
    val cfg = LiveStatusPrefs.readPush(this)
    pw.println("ls.push.enabled=${StatusStore.pushEnabled}")
    // 출처·지문만 찍는다. 토큰은 dump 에 넣지 않는다(rollout 계획 2.6).
    pw.println("ls.push.source=${cfg?.source ?: "-"}")
    pw.println("ls.push.rev=${cfg?.rev ?: "-"}")
    pw.println("ls.watch.armed=${watch.armed}")
    pw.println("ls.watch.inMs=${if (watch.armed) watch.triggerAt - SystemClock.elapsedRealtime() else -1}")
    pw.println("ls.watch.runs=$watchRuns")
    pw.println("ls.watch.last=$watchLast")
    pw.println("ls.fallback.runs=$fallbackRuns")
    pw.println("ls.fallback.ok=$fallbackOk")
    pw.println("ls.fallback.fail=$fallbackFail")
    pw.println("ls.fallback.last=$fallbackLast")
    pw.println("ls.clock.uptime=${SystemClock.uptimeMillis()}")
    pw.println("ls.clock.elapsed=${SystemClock.elapsedRealtime()}")
    if (ch == null) return
    val h = ch.health()
    val now = SystemClock.elapsedRealtime()
    pw.println("ls.push.state=${h.state}")
    pw.println("ls.push.lastFrameAgo=${if (h.lastFrameElapsed > 0) (now - h.lastFrameElapsed) / 1000 else -1}")
    pw.println("ls.push.frames=${h.frames}")
    pw.println("ls.push.msgs=${h.messages}")
    pw.println("ls.push.accepted=$pushAccepted")
    pw.println("ls.push.rejected=$pushRejected")
    pw.println("ls.push.replayed=${h.replayed}")
    pw.println("ls.push.reconnects=${h.reconnects}")
    pw.println("ls.push.wl=$pushWl")
    hostLines().forEach { pw.println("ls.push.host." + it.replaceFirst(":", "=")) }
  }
}
