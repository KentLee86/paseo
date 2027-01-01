package sh.paseo.livestatus.push

import java.net.URLEncoder
import kotlin.random.Random
import sh.paseo.livestatus.PushConfig

/**
 * ntfy 토픽 구독 하나(plan 4.2). 서비스가 살아 있고 push 설정이 있으면 항상 붙어 있다.
 *
 * 전송은 HTTP JSON 스트림(`GET {url}/{topic}/json?since=…`)이다. ntfy v2.28.0 의 WebSocket 은 keepalive 를
 * ping 제어 프레임으로 보내 OkHttp 리스너에 보이지 않지만, JSON 스트림은 45초마다 `keepalive` 이벤트를 보낸다
 * (VM 확인, results/vm-test.md 2단계 "설계 변경"). 그래서 lastFrame 기반 생존 판정(4.5)이 그대로 성립한다.
 *
 * 순수 JVM: 전송·지연 실행·시계·로그를 주입받는다([OkHttpStream] 이 Android 쪽 구현).
 * 생존 판정은 깨어나는 지점(감시 알람·화면 켜짐·망 변경)과 화면이 켜진 동안의 1회 지연 실행에서만 한다.
 */
internal class NtfyChannel(
  private val cfg: PushConfig,
  private val cursor: Cursor,
  private val listener: Listener,
  private val transport: Transport,
  private val scheduler: Scheduler,
  private val clock: Clock,
  private val log: (String) -> Unit = {},
  private val jitter: () -> Double = { Random.nextDouble() },
) {
  interface Listener {
    fun onHostSummary(e: NtfyEvent, replay: Boolean)
    fun onHealth(h: ChannelHealth, reason: String)
  }

  interface Cursor {
    fun read(): Pair<String?, Long>
    fun write(id: String, wall: Long)
  }

  /** 스트림 하나를 연다. 콜백은 아무 스레드에서 와도 된다. */
  interface Transport {
    fun open(url: String, token: String?, readTimeoutMs: Long, sink: Sink): Handle
  }

  interface Sink {
    /** HTTP 2xx 응답을 받았다. */
    fun onOpen()
    fun onLine(line: String)
    /** 연결 실패·응답 오류·읽기 타임아웃·스트림 끝. */
    fun onDown(why: String)
  }

  fun interface Handle { fun cancel() }

  interface Scheduler {
    fun post(delayMs: Long, r: Runnable)
    fun cancel(r: Runnable)
  }

  interface Clock {
    fun elapsed(): Long
    fun wall(): Long
  }

  companion object {
    private val BACKOFF_S = longArrayOf(5, 10, 15, 20, 30, 45, 60, 120)
    private const val CURSOR_PERSIST_MS = 10_000L

    /**
     * 401/403 뒤 다음 시도까지(rollout 계획 1.5). ntfy 는 인증 실패를 IP 마다 분당 1개만 채워 주고, 다 쓰면
     * 그 IP 의 인증 요청 전체가 429 가 된다. push.nalke.net 은 모든 앱이 Traefik IP 하나를 나눠 쓴다.
     */
    const val AUTH_HOLD_MS = 900_000L

    /** 429 뒤 최소 대기. 요청 한도는 5초에 1개 보충이다. */
    const val RATE_LIMIT_MIN_MS = 60_000L

    fun streamUrl(base: String, topic: String, since: String): String =
      "${base.trimEnd('/')}/$topic/json?since=${URLEncoder.encode(since, "UTF-8")}"
  }

  private val lock = Any()
  private var handle: Handle? = null
  private var epoch = 0
  private var health = ChannelHealth()
  private var openWall = 0L
  private var stopped = true
  private var everOpened = false
  private var lastId: String? = null
  private var lastMsgWall = 0L
  private var cursorSavedAt = Long.MIN_VALUE / 2
  @Volatile var interactive = false
    set(value) {
      field = value
      if (value) scheduleDeadCheck() else scheduler.cancel(deadCheck)
    }
  @Volatile var badFrames = 0L
    private set

  /** 죽은 연결도 OkHttp 가 끊도록 keepalive 세 번 + 30초를 읽기 제한으로 쓴다. */
  val readTimeoutMs: Long get() = WatchRule.deadAfter(cfg.keepaliveMs)

  private val retry = Runnable { connect("backoff") }
  private val resume = Runnable { connect("resume") }
  private val flushCursor = Runnable { synchronized(lock) { saveCursor(force = true) } }
  private val deadCheck = Runnable {
    if (WatchRule.channelDead(clock.elapsed(), health(), cfg.keepaliveMs)) reconnectNow("dead_check")
  }

  fun health(): ChannelHealth = synchronized(lock) { health }

  /** 메모리의 since 커서(prefs 는 10초마다 쓴다). */
  fun lastId(): String? = synchronized(lock) { lastId }

  fun start() {
    synchronized(lock) {
      if (!stopped) return
      stopped = false
      val (id, wall) = cursor.read()
      lastId = id
      lastMsgWall = wall
      // 아직 한 번도 열리지 않았으면 시작 시각부터 끊긴 것으로 센다(5분 뒤 push 는 STALE).
      health = health.copy(downSinceElapsed = clock.elapsed())
    }
    connect("start")
  }

  /** 이 채널과 같은 ntfy 토픽(url·topic)인가. 커서는 토픽마다 다르므로 같을 때만 이어 쓴다. */
  fun sameTarget(other: PushConfig?): Boolean = other != null && other.url == cfg.url && other.topic == cfg.topic

  /**
   * [keepCursor] 가 false 면 커서를 쓰지 않는다. push 를 끄거나 토픽을 바꿀 때 설정 쪽이 지운 커서를
   * 여기서 되살리면, 다음 연결이 `since=<옛 id>` 로 붙어 재생을 건너뛰고 host 상태 없이 다음 발행까지 기다린다.
   */
  fun stop(keepCursor: Boolean = true) {
    val old: Handle?
    synchronized(lock) {
      stopped = true
      epoch++
      old = handle
      handle = null
      if (keepCursor) saveCursor(force = true)
    }
    listOf(retry, resume, deadCheck, flushCursor).forEach(scheduler::cancel)
    old?.cancel()
    setState(ChannelState.OFF, "stop")
  }

  /** 감시·망 변경·화면 켜짐에서. 백오프를 처음으로 되돌리고 바로 다시 붙는다. PAUSED·AUTH 중이면 무시한다. */
  fun reconnectNow(reason: String) {
    val old: Handle?
    synchronized(lock) {
      if (stopped || health.state == ChannelState.PAUSED || health.state == ChannelState.AUTH) return
      epoch++
      old = handle
      handle = null
      health = health.copy(failures = 0, downSinceElapsed = health.downSinceElapsed.takeIf { it > 0 } ?: clock.elapsed())
    }
    scheduler.cancel(retry)
    old?.cancel()
    connect(reason)
  }

  /** 서비스가 소급 판정(4.5)한 끊김 시작 시각을 넣는다. */
  fun markDownSince(elapsed: Long) = synchronized(lock) {
    if (health.downSinceElapsed == 0L || elapsed < health.downSinceElapsed) health = health.copy(downSinceElapsed = elapsed)
  }

  /** 시험: 연결을 닫고 ms 동안 다시 붙지 않는다(since 재생 시험). */
  fun pause(ms: Long) {
    val old: Handle?
    synchronized(lock) {
      if (stopped) return
      epoch++
      old = handle
      handle = null
      health = health.copy(downSinceElapsed = clock.elapsed())
    }
    scheduler.cancel(retry)
    old?.cancel()
    setState(ChannelState.PAUSED, "pause")
    scheduler.post(ms, resume)
  }

  private fun connect(reason: String) {
    val myEpoch: Int
    val since: String
    synchronized(lock) {
      if (stopped || handle != null) return
      epoch++
      myEpoch = epoch
      since = PushMerge.sinceParam(lastId, lastMsgWall, clock.wall())
    }
    setState(ChannelState.CONNECTING, reason)
    log("push connect since=$since reason=$reason")
    val h = transport.open(streamUrl(cfg.url, cfg.topic, since), cfg.token, readTimeoutMs, StreamSink(myEpoch))
    val keep = synchronized(lock) { (epoch == myEpoch && !stopped).also { if (it) handle = h } }
    if (!keep) h.cancel()
  }

  private inner class StreamSink(private val myEpoch: Int) : Sink {
    private fun current() = synchronized(lock) { epoch == myEpoch && !stopped }

    override fun onOpen() {
      if (!current()) return
      val now = clock.elapsed()
      synchronized(lock) {
        openWall = clock.wall()
        health = health.copy(
          openSinceElapsed = now,
          downSinceElapsed = 0,
          lastFrameElapsed = now,
          failures = 0,
          reconnects = health.reconnects + if (everOpened) 1 else 0,
        )
        everOpened = true
      }
      setState(ChannelState.OPEN, "open")
      scheduleDeadCheck()
    }

    override fun onLine(line: String) {
      if (line.isBlank() || !current()) return
      val now = clock.elapsed()
      val e = NtfyEvent.parse(line)
      var replay = false
      synchronized(lock) {
        health = health.copy(lastFrameElapsed = now, frames = health.frames + 1)
        if (e == null) badFrames++
        if (e != null && e.event == NtfyEvent.MESSAGE) {
          replay = e.timeSec * 1000 < openWall
          health = health.copy(messages = health.messages + 1, replayed = health.replayed + if (replay) 1 else 0)
          lastId = e.id
          lastMsgWall = clock.wall()
          saveCursor(force = false)
        }
      }
      if (e != null && e.event == NtfyEvent.MESSAGE) listener.onHostSummary(e, replay)
      scheduleDeadCheck()
    }

    override fun onDown(why: String) {
      if (!current()) return
      val auth = why == "http 401" || why == "http 403"
      val delay: Long
      synchronized(lock) {
        handle = null
        val failures = health.failures + 1
        health = health.copy(failures = failures, downSinceElapsed = health.downSinceElapsed.takeIf { it > 0 } ?: clock.elapsed())
        val base = BACKOFF_S[minOf(failures - 1, BACKOFF_S.size - 1)] * 1000
        val backoff = (base * (0.8 + jitter() * 0.4)).toLong()
        delay = when {
          auth -> AUTH_HOLD_MS
          why == "http 429" -> maxOf(backoff, RATE_LIMIT_MIN_MS)
          else -> backoff
        }
      }
      setState(if (auth) ChannelState.AUTH else ChannelState.BACKOFF, "$why retry=${delay}ms")
      scheduler.cancel(retry)
      scheduler.post(delay, retry)
    }
  }

  private fun setState(state: ChannelState, reason: String) {
    val (changed, h) = synchronized(lock) {
      val changed = health.state != state
      health = health.copy(state = state)
      changed to health
    }
    if (!changed) return
    log("push health state=$state reason=$reason failures=${h.failures}")
    listener.onHealth(h, reason)
  }

  private fun scheduleDeadCheck() {
    if (!interactive) return
    val h = health()
    if (h.state != ChannelState.OPEN) return
    scheduler.cancel(deadCheck)
    val at = h.lastFrameElapsed + WatchRule.deadAfter(cfg.keepaliveMs) + 1_000
    scheduler.post((at - clock.elapsed()).coerceAtLeast(0L), deadCheck)
  }

  /** lock 안에서 부른다. 10초 안에 다시 오면 미뤄 두었다가 끝에 한 번 쓴다. */
  private fun saveCursor(force: Boolean) {
    val id = lastId ?: return
    val now = clock.elapsed()
    if (!force && now - cursorSavedAt < CURSOR_PERSIST_MS) {
      scheduler.cancel(flushCursor)
      scheduler.post(CURSOR_PERSIST_MS - (now - cursorSavedAt), flushCursor)
      return
    }
    cursorSavedAt = now
    cursor.write(id, lastMsgWall)
  }
}
