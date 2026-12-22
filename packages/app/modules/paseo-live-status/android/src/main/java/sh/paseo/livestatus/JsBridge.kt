package sh.paseo.livestatus

import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import android.os.SystemClock
import java.lang.ref.WeakReference

/** 모듈 인스턴스·React 컨텍스트 참조와 `onWake` 이벤트 발신. JS 가 없으면 모든 호출이 조용히 무시된다. */
internal object JsBridge {
  private var module: WeakReference<PaseoLiveStatusModule>? = null
  private var react: WeakReference<ReactContext>? = null
  @Volatile var jsReady = false
  @Volatile var wakesSent = 0
    private set

  fun attach(m: PaseoLiveStatusModule, rc: ReactContext?) {
    module = WeakReference(m)
    react = rc?.let(::WeakReference)
  }

  fun detach(m: PaseoLiveStatusModule) {
    if (module?.get() === m) {
      module = null
      react = null
      jsReady = false
    }
  }

  fun reactContext(): ReactContext? = react?.get()?.takeIf { it.hasActiveReactInstance() }

  fun emitWake(reason: String) {
    if (!jsReady) return
    val m = module?.get() ?: return
    runCatching { m.sendEvent("onWake", mapOf("reason" to reason)) }
      .onSuccess { wakesSent++; Log.i(LiveStatusService.TAG, "wake reason=$reason") }
      .onFailure { Log.w(LiveStatusService.TAG, "wake_failed ${it.javaClass.simpleName}") }
  }
}

/**
 * 화면 꺼짐 폴백: JS 의 `ONE_SHOT_SYNC_TASK` 를 한 번 돌려 daemon 에 잠깐 붙어 스냅샷을 다시 받는다(plan 4.5).
 * JS 인스턴스가 없으면(`no_js`) 하지 않는다. 끝은 RN 의 태스크 종료 이벤트로 받는다(타임아웃도 같은 이벤트).
 */
internal object JsOneShot {
  /** JS `ONE_SHOT_SYNC_TASK` 와 같은 값. */
  const val TASK_KEY = "PaseoLiveStatusSync"
  private const val TIMEOUT_MS = 15_000L
  @Volatile var runningId: Int? = null
    private set
  private var startedAt = 0L
  private var onDone: ((Long) -> Unit)? = null
  private var listenedOn: WeakReference<ReactContext>? = null

  private val listener = object : HeadlessJsTaskEventListener {
    override fun onHeadlessJsTaskStart(taskId: Int) {}
    override fun onHeadlessJsTaskFinish(taskId: Int) {
      if (taskId != runningId) return
      val done = onDone
      val ms = SystemClock.elapsedRealtime() - startedAt
      runningId = null
      onDone = null
      done?.invoke(ms)
    }
  }

  /** "started" | "no_js" | "busy" | "error:<클래스>". UI 스레드에서 부른다. */
  fun start(reason: String, serverIds: List<String>, onDone: (elapsedMs: Long) -> Unit): String {
    UiThreadUtil.assertOnUiThread()
    if (runningId != null) return "busy"
    val rc = JsBridge.reactContext()
    if (!JsBridge.jsReady || rc == null) return "no_js"
    return runCatching {
      val ctx = HeadlessJsTaskContext.getInstance(rc)
      if (listenedOn?.get() !== rc) {
        ctx.addTaskEventListener(listener)
        listenedOn = WeakReference(rc)
      }
      val data = Arguments.createMap().apply {
        putString("reason", reason)
        putArray("serverIds", Arguments.createArray().apply { serverIds.forEach { pushString(it) } })
      }
      this.onDone = onDone
      startedAt = SystemClock.elapsedRealtime()
      runningId = ctx.startTask(HeadlessJsTaskConfig(TASK_KEY, data, TIMEOUT_MS, true))
      "started"
    }.getOrElse {
      this.onDone = null
      runningId = null
      "error:${it.javaClass.simpleName}"
    }
  }

  /** React 인스턴스가 사라졌을 때. 돌던 폴백은 끝난 것으로 알린다(결과 판정은 서비스가 한다). */
  fun reset() {
    val done = onDone
    val ms = SystemClock.elapsedRealtime() - startedAt
    runningId = null
    onDone = null
    listenedOn = null
    done?.invoke(ms)
  }
}

/**
 * 화면이 켜진 동안 헤드리스 JS 태스크 하나를 열어 둔다(태스크가 열려 있으면 백그라운드에서도 JS 타이머가 돈다).
 * 화면이 꺼지면 닫는다.
 */
internal object JsKeepAlive {
  /** JS 의 `KEEP_ALIVE_TASK` 와 같은 값. */
  const val TASK_KEY = "PaseoLiveStatusKeepAlive"
  @Volatile private var taskId: Int? = null
  val active: Boolean get() = taskId != null

  fun start() = UiThreadUtil.runOnUiThread {
    val rc = JsBridge.reactContext()
    val current = taskId
    if (current != null && rc != null && HeadlessJsTaskContext.getInstance(rc).isTaskRunning(current)) return@runOnUiThread
    taskId = null
    if (!JsBridge.jsReady || rc == null) return@runOnUiThread
    taskId = runCatching {
      HeadlessJsTaskContext.getInstance(rc)
        .startTask(HeadlessJsTaskConfig(TASK_KEY, Arguments.createMap(), 0L, true))
    }.onFailure { Log.w(LiveStatusService.TAG, "keepalive_start_failed ${it.javaClass.simpleName}") }.getOrNull()
    if (taskId != null) Log.i(LiveStatusService.TAG, "keepalive start id=$taskId")
  }

  fun stop() = UiThreadUtil.runOnUiThread {
    val id = taskId ?: return@runOnUiThread
    taskId = null
    JsBridge.reactContext()?.let { runCatching { HeadlessJsTaskContext.getInstance(it).finishTask(id) } }
    Log.i(LiveStatusService.TAG, "keepalive stop id=$id")
  }

  /** React 인스턴스가 사라졌을 때. */
  fun reset() { taskId = null }
}
