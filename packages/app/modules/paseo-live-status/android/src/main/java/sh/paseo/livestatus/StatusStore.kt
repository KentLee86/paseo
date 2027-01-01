package sh.paseo.livestatus

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.CopyOnWriteArrayList
import org.json.JSONObject
import sh.paseo.livestatus.push.ChannelHealth
import sh.paseo.livestatus.push.HostSummary
import sh.paseo.livestatus.push.JsView
import sh.paseo.livestatus.push.MergeConfig
import sh.paseo.livestatus.push.MergeInput
import sh.paseo.livestatus.push.MergeResult
import sh.paseo.livestatus.push.PushHostState
import sh.paseo.livestatus.push.PushMerge

/**
 * 원천 둘(JS 스냅샷, ntfy host 요약)과 채널 상태를 들고 있다.
 * push 가 꺼져 있으면 1단계와 같이 JS 스냅샷과 [FreshnessRule] 만 쓴다. 켜져 있으면 [PushMerge.merge] 결과를 쓴다.
 * 시험 주입(hold) 중에는 push 와 무관하게 주입본을 쓴다.
 * 리스너는 (병합) 내용이나 freshness 가 바뀔 때 메인 스레드에서 불린다.
 */
object StatusStore {
  private const val TAG = "PaseoLiveStatus"
  private const val KEY = "snapshot.v1"
  private const val PUSH_KEY = "push.hosts.v1"
  private const val PERSIST_EVERY_MS = 5 * 60_000L

  private val main = Handler(Looper.getMainLooper())
  private val listeners = CopyOnWriteArrayList<(StatusSnapshot) -> Unit>()
  private val lock = Any()

  /** JS(또는 시험 주입) 스냅샷. */
  @Volatile private var memory: StatusSnapshot? = null
  /** elapsedRealtime. 0 = 이 프로세스에서 받은 적 없음. */
  @Volatile private var lastSourceAt = 0L
  @Volatile private var jsReceivedWall = 0L
  @Volatile private var lastWakeAt = 0L
  @Volatile private var lastLiveAtWall = 0L
  @Volatile private var hold = false
  private var lastPersistAt = 0L
  private var lastFreshness: Freshness? = null
  private var lastNotified: StatusSnapshot? = null

  @Volatile var pushEnabled = false
    private set
  private val push = HashMap<String, PushHostState>()
  private val pushRaw = HashMap<String, String>()
  @Volatile private var channel = ChannelHealth()
  @Volatile private var mergeCfg = MergeConfig()

  /** 마지막 리스너 알림의 이유(fanout 로그용): js | push | fresh | debug. */
  @Volatile var lastReason = "js"
    private set

  data class PushApply(val decision: PushMerge.Decision, val contentChanged: Boolean, val freshnessChanged: Boolean)

  private fun jsSnapshot(ctx: Context): StatusSnapshot {
    memory?.let { return it }
    synchronized(lock) {
      memory?.let { return it }
      val stored = LiveStatusPrefs.sp(ctx).getString(KEY, null)?.let(StatusSnapshot::parse)
      return (stored ?: StatusSnapshot.EMPTY).also { memory = it }
    }
  }

  private fun merged(): Boolean = pushEnabled && !hold

  /** push 병합 결과. push 꺼짐이어도 계산은 한다(dump·pushStatus 용). */
  fun mergeView(ctx: Context): MergeResult {
    val js = jsSnapshot(ctx)
    val input = synchronized(lock) {
      MergeInput(
        nowElapsed = SystemClock.elapsedRealtime(),
        nowWall = System.currentTimeMillis(),
        lastWakeAt = lastWakeAt,
        js = if (lastSourceAt == 0L && js === StatusSnapshot.EMPTY) null
        else JsView(js, lastSourceAt, if (lastSourceAt > 0) jsReceivedWall else js.updatedAt),
        push = HashMap(push),
        channel = channel,
        cfg = mergeCfg,
      )
    }
    return PushMerge.merge(input)
  }

  fun current(ctx: Context): StatusSnapshot = if (merged()) mergeView(ctx).snapshot else jsSnapshot(ctx)

  /** JS 수신 진단(dump `ls.js.*`). hold 중·parse 실패도 수신으로 센다. */
  internal val jsReceipts = JsReceipts()

  /** parse 실패·hold 중이면 false 이고 상태는 그대로다. 반환값은 내용 변경 여부. */
  fun update(ctx: Context, json: String): Boolean {
    val s = StatusSnapshot.parse(json)
    jsReceipts.record(SystemClock.elapsedRealtime(), s)
    if (hold) return false
    if (s == null) { Log.w(TAG, "snapshot_rejected len=${json.length}"); return false }
    val changed = accept(ctx, s, SystemClock.elapsedRealtime())
    Log.i(TAG, "js snapshot hosts=${s.hosts.online}/${s.hosts.total} changed=$changed")
    return changed
  }

  fun freshness(ctx: Context): Freshness =
    if (merged()) mergeView(ctx).freshness
    else FreshnessRule.of(SystemClock.elapsedRealtime(), lastSourceAt, lastWakeAt, jsSnapshot(ctx).hosts)

  /** 다음 freshness 전환 시각(elapsedRealtime). 없으면 null. */
  fun nextTransitionAt(ctx: Context): Long? =
    if (merged()) mergeView(ctx).nextTransitionAt
    else FreshnessRule.nextTransitionAt(SystemClock.elapsedRealtime(), lastSourceAt, lastWakeAt, jsSnapshot(ctx).hosts)

  /** 마지막으로 LIVE 였던 벽시계 시각. 없으면 0. STALE 경과 표시에 쓴다. */
  fun lastLiveAtWallClock(ctx: Context): Long =
    if (merged()) mergeView(ctx).lastLiveWall.takeIf { it > 0 } ?: lastLiveAtWall else lastLiveAtWall

  /** 이 프로세스에서 JS 스냅샷을 마지막으로 받은 시각(elapsedRealtime, 0 = 없음). 폴백 성공 판정용. */
  internal val jsReceivedAt: Long get() = lastSourceAt

  fun addListener(l: (StatusSnapshot) -> Unit) { listeners.addIfAbsent(l) }
  fun removeListener(l: (StatusSnapshot) -> Unit) { listeners.remove(l) }

  /** 서비스가 SCREEN_ON 때 부른다. REFRESHING 유예를 연다. */
  internal fun noteWake(ctx: Context) {
    lastWakeAt = SystemClock.elapsedRealtime()
    checkFreshness(ctx)
  }

  /** freshness(push 켜짐이면 병합 내용도)가 바뀌었으면 리스너를 부른다. 반환값은 freshness 변경 여부. */
  internal fun checkFreshness(ctx: Context): Boolean = reevaluate(ctx, "fresh").second

  // ---------- push ----------

  /** push 설정이 생기거나 사라질 때. 켜질 때 저장된 host 상태를 읽어 `at` 기준으로 수명을 다시 계산한다. */
  internal fun setPushEnabled(ctx: Context, on: Boolean, cfg: MergeConfig) {
    synchronized(lock) {
      mergeCfg = cfg
      pushEnabled = on
      push.clear()
      pushRaw.clear()
      channel = ChannelHealth()
      if (on) restorePush(ctx)
    }
    reevaluate(ctx, "push")
  }

  internal fun setMergeConfig(ctx: Context, cfg: MergeConfig) {
    mergeCfg = cfg
    reevaluate(ctx, "fresh")
  }

  /** ntfy 메시지 하나. `s == null` 이면 우리 형식이 아니다(PARSE). OkHttp 스레드에서 불러도 된다. */
  internal fun acceptPush(ctx: Context, s: HostSummary?, raw: String?, ntfyId: String): PushApply {
    val now = SystemClock.elapsedRealtime()
    val nowWall = System.currentTimeMillis()
    val decision = synchronized(lock) {
      val known = jsSnapshot(ctx).hostList?.map { it.serverId }?.toSet()
      val d = PushMerge.decide(s?.let { push[it.sid] }, s, known)
      if (d == PushMerge.Decision.ACCEPT && s != null) {
        push[s.sid] = PushMerge.state(s, ntfyId, now, nowWall, mergeCfg.hostStaleMs)
        if (raw != null) pushRaw[s.sid] = raw
        persistPush(ctx)
      }
      d
    }
    if (decision != PushMerge.Decision.ACCEPT) return PushApply(decision, false, false)
    val (content, fresh) = reevaluate(ctx, "push")
    return PushApply(decision, content, fresh)
  }

  /** 채널 상태 전환. 반환값은 overall freshness 변경 여부. */
  internal fun setChannelHealth(ctx: Context, h: ChannelHealth): Boolean {
    channel = h
    return reevaluate(ctx, "fresh").second
  }

  /** JS 스냅샷(push 병합 전)에서 그 host 가 online 인가. hostList 가 없으면 hosts.online 으로 근사. */
  internal fun jsHostOnline(ctx: Context, serverId: String): Boolean {
    val js = jsSnapshot(ctx)
    val list = js.hostList ?: return js.hosts.online > 0
    return list.any { it.serverId == serverId && it.online }
  }

  internal fun pushHosts(): Map<String, PushHostState> = synchronized(lock) { HashMap(push) }

  private fun persistPush(ctx: Context) {
    val o = JSONObject()
    for ((sid, raw) in pushRaw) {
      val p = push[sid] ?: continue
      o.put(sid, JSONObject().put("raw", raw).put("receivedWall", p.receivedWall).put("id", p.ntfyId))
    }
    LiveStatusPrefs.sp(ctx).edit().putString(PUSH_KEY, o.toString()).apply()
  }

  private fun restorePush(ctx: Context) {
    val text = LiveStatusPrefs.sp(ctx).getString(PUSH_KEY, null) ?: return
    val now = SystemClock.elapsedRealtime()
    val nowWall = System.currentTimeMillis()
    runCatching {
      val o = JSONObject(text)
      for (sid in o.keys()) {
        val e = o.getJSONObject(sid)
        val raw = e.getString("raw")
        val s = HostSummary.parse(raw) ?: continue
        push[sid] = PushMerge.state(s, e.optString("id"), now, nowWall, mergeCfg.hostStaleMs)
        pushRaw[sid] = raw
      }
    }.onFailure { Log.w(TAG, "push_restore_failed ${it.javaClass.simpleName}") }
  }

  // ---------- 시험 ----------

  /** 시험 주입. ageMs 만큼 오래된 원천으로 기록한다. hold 면 이후 JS 의 update 를 무시한다. */
  internal fun debugSet(ctx: Context, json: String, ageMs: Long, hold: Boolean): Boolean {
    val s = StatusSnapshot.parse(json) ?: return false
    this.hold = hold
    accept(ctx, s, SystemClock.elapsedRealtime() - ageMs.coerceAtLeast(0L), force = true)
    return true
  }

  internal fun debugRelease(ctx: Context) {
    hold = false
    reevaluate(ctx, "debug")
  }

  /** 시험용: 이 프로세스에서 원천을 받은 적 없는 상태(NO_SOURCE)로 되돌린다. */
  internal fun debugForget(ctx: Context) {
    lastSourceAt = 0L
    lastLiveAtWall = 0L
    checkFreshness(ctx)
  }

  internal val holding: Boolean get() = hold

  // ---------- 내부 ----------

  private fun accept(ctx: Context, s: StatusSnapshot, sourceAt: Long, force: Boolean = false): Boolean {
    val now = SystemClock.elapsedRealtime()
    synchronized(lock) {
      // 프로세스 시작 뒤 첫 수신은 저장본과 비교한다(1단계와 같은 변경 판정).
      if (lastNotified == null) lastNotified = current(ctx)
      memory = s
      lastSourceAt = sourceAt
      jsReceivedWall = System.currentTimeMillis() - (now - sourceAt)
      // 원천이 말한 시점에 호스트가 연결돼 있었으면 그때가 마지막 LIVE 다(주입한 오래된 원천도 같은 규칙).
      if (s.hosts.online > 0 || s.hosts.total == 0) lastLiveAtWall = jsReceivedWall
    }
    val (changed, _) = reevaluate(ctx, "js", force)
    synchronized(lock) {
      if (changed || force || now - lastPersistAt > PERSIST_EVERY_MS) {
        LiveStatusPrefs.sp(ctx).edit().putString(KEY, s.toJson()).apply()
        lastPersistAt = now
      }
    }
    return changed
  }

  /** 지금 표시할 내용·freshness 를 다시 계산해 바뀌었으면 알린다. 반환값은 (내용 변경, freshness 변경). */
  private fun reevaluate(ctx: Context, reason: String, force: Boolean = false): Pair<Boolean, Boolean> {
    val snap: StatusSnapshot
    val changed: Boolean
    val freshChanged: Boolean
    synchronized(lock) {
      snap = current(ctx)
      val f = freshness(ctx)
      changed = lastNotified?.sameContent(snap) != true
      freshChanged = f != lastFreshness
      lastNotified = snap
      lastFreshness = f
    }
    if (changed || freshChanged || force) {
      lastReason = if (changed || force) reason else "fresh"
      notifyListeners(snap)
    }
    return changed to freshChanged
  }

  private fun notifyListeners(s: StatusSnapshot) {
    if (listeners.isEmpty()) return
    val run = Runnable { listeners.forEach { runCatching { it(s) }.onFailure { e -> Log.w(TAG, "listener_failed", e) } } }
    if (Looper.myLooper() == Looper.getMainLooper()) run.run() else main.post(run)
  }
}
