package sh.paseo.livestatus.push

import sh.paseo.livestatus.Freshness
import sh.paseo.livestatus.FreshnessRule
import sh.paseo.livestatus.Group
import sh.paseo.livestatus.HostEntry
import sh.paseo.livestatus.HostsSummary
import sh.paseo.livestatus.StatusCounts
import sh.paseo.livestatus.StatusItem
import sh.paseo.livestatus.StatusSnapshot

/**
 * JS 스냅샷과 ntfy host 요약을 host 단위로 합친다(plan 3.5·4.3). 순수 JVM.
 * 시각: *Elapsed 는 elapsedRealtime, *Wall 은 currentTimeMillis.
 */
object PushMerge {
  const val HOST_STALE_MS = 25 * 60_000L
  const val CHANNEL_STALE_MS = 5 * 60_000L
  const val SKEW_MS = 60_000L
  const val SINCE_WINDOW_MS = 11 * 60_000L
  const val SINCE_FALLBACK = "11m"

  enum class Decision { PARSE, UNKNOWN_HOST, DUP, OLD, ACCEPT }

  /**
   * 3.5 표. `known` 은 JS `hostList` 의 serverId(비었거나 null 이면 모든 sid 를 받는다).
   * ACCEPT 가 아니면 상태를 바꾸지 않는다.
   */
  fun decide(prev: PushHostState?, s: HostSummary?, known: Set<String>?): Decision = when {
    s == null -> Decision.PARSE
    !known.isNullOrEmpty() && s.sid !in known -> Decision.UNKNOWN_HOST
    prev == null -> Decision.ACCEPT
    prev.summary.boot == s.boot && s.seq == prev.summary.seq -> Decision.DUP
    prev.summary.boot == s.boot && s.seq < prev.summary.seq -> Decision.OLD
    prev.summary.boot != s.boot && s.at < prev.summary.at -> Decision.OLD
    else -> Decision.ACCEPT
  }

  /** `at` 이 이미 지난 만큼 수명을 깎는다. 미래 `at` 은 지금으로 본다. off 면 받은 즉시 만료. */
  fun aliveUntil(receivedElapsed: Long, nowWall: Long, at: Long, off: Boolean, hostStaleMs: Long): Long =
    if (off) receivedElapsed
    else receivedElapsed + maxOf(0L, hostStaleMs - maxOf(0L, nowWall - at))

  fun state(s: HostSummary, ntfyId: String, nowElapsed: Long, nowWall: Long, hostStaleMs: Long) = PushHostState(
    summary = s,
    receivedElapsed = nowElapsed,
    aliveUntilElapsed = aliveUntil(nowElapsed, nowWall, s.at, s.off, hostStaleMs),
    receivedWall = nowWall,
    ntfyId = ntfyId,
  )

  /** 2.5: 11분 안에 받은 id 가 있으면 그 id, 아니면 `11m`. 미래 시각(시계 되돌림)도 `11m`. */
  fun sinceParam(lastId: String?, lastMsgWall: Long, nowWall: Long): String =
    if (!lastId.isNullOrEmpty() && lastMsgWall in 1..nowWall && nowWall - lastMsgWall <= SINCE_WINDOW_MS) lastId
    else SINCE_FALLBACK

  fun merge(i: MergeInput): MergeResult {
    val cfg = i.cfg
    val js = i.js
    val now = i.nowElapsed
    val jsHosts = jsHostViews(js?.snap)
    val jsIds = jsHosts.map { it.serverId }
    val hasHostList = !js?.snap?.hostList.isNullOrEmpty()
    val ids = if (hasHostList) jsIds else jsIds + i.push.keys.filter { it !in jsIds }.sorted()
    val channelStale = i.channel.downSinceElapsed > 0 && now - i.channel.downSinceElapsed > cfg.channelStaleMs
    val jsReceived = js != null && js.receivedElapsed > 0
    val jsFresh = jsReceived && now - js!!.receivedElapsed <= cfg.jsStaleMs
    val waking = i.lastWakeAt > 0 && now - i.lastWakeAt <= cfg.wakeGraceMs

    val views = ArrayList<HostView>()
    val pieces = ArrayList<StatusItem>()
    var updatedAt = 0L
    for (id in ids) {
      val jh = jsHosts.firstOrNull { it.serverId == id }
      val p = i.push[id]
      val jsLive = jsFresh && jh != null && jh.online
      val pushLive = p != null && !p.summary.off && now <= p.aliveUntilElapsed && !channelStale
      val source = when {
        jsLive -> Source.JS
        p == null -> Source.JS
        jh == null -> Source.PUSH
        p.summary.at >= js!!.receivedWall - cfg.skewMs -> Source.PUSH
        else -> Source.JS
      }
      val fresh = when {
        jsLive || pushLive -> Freshness.LIVE
        waking -> Freshness.REFRESHING
        jh == null && p == null -> Freshness.NO_SOURCE
        else -> Freshness.STALE
      }
      val label = jh?.label?.takeIf { it.isNotEmpty() } ?: p?.summary?.h?.takeIf { it.isNotEmpty() } ?: id
      val counts: StatusCounts
      if (source == Source.PUSH && p != null) {
        counts = p.summary.counts
        pieces += p.summary.items.map { it.copy(host = label) }
        updatedAt = maxOf(updatedAt, p.summary.at)
      } else {
        counts = jh?.counts ?: StatusCounts(0, 0, 0)
        pieces += js?.snap?.items.orEmpty().filter { it.serverId == id }
        if (js != null) updatedAt = maxOf(updatedAt, js.snap.updatedAt)
      }
      val jsLiveWall = if (jh != null && jh.online && js != null) js.receivedWall else 0L
      val pushLiveWall = if (p != null && !p.summary.off) p.summary.at else 0L
      views += HostView(id, label, source, fresh, counts, maxOf(jsLiveWall, pushLiveWall))
    }

    val counts = StatusCounts(views.sumOf { it.counts.decision }, views.sumOf { it.counts.review }, views.sumOf { it.counts.running })
    val items = pieces.sortedWith(ITEM_ORDER).take(StatusSnapshot.MAX_ITEMS)
    val live = views.count { it.fresh == Freshness.LIVE }
    val snapshot = StatusSnapshot(
      v = 1,
      updatedAt = updatedAt,
      hosts = HostsSummary(views.size, live),
      counts = counts,
      items = items,
      hostList = views.map { HostEntry(it.serverId, it.label, it.fresh == Freshness.LIVE, it.counts) },
    )
    val (overall, lastLiveWall) = overall(views, jsReceived, jsFresh, waking)
    return MergeResult(snapshot, overall, views, lastLiveWall, nextTransitionAt(i, jsReceived))
  }

  private fun overall(views: List<HostView>, jsReceived: Boolean, jsFresh: Boolean, waking: Boolean): Pair<Freshness, Long> {
    val maxLive = views.maxOfOrNull { it.lastLiveWall } ?: 0L
    if (views.isEmpty()) {
      // host 가 하나도 없으면 기존 FreshnessRule(total==0) 과 같다.
      val f = when {
        !jsReceived -> Freshness.NO_SOURCE
        jsFresh -> Freshness.LIVE
        waking -> Freshness.REFRESHING
        else -> Freshness.STALE
      }
      return f to 0L
    }
    val anyLive = views.any { it.fresh == Freshness.LIVE }
    if (!jsReceived && !anyLive) return Freshness.NO_SOURCE to maxLive
    val countedStale = views.filter { it.fresh == Freshness.STALE && it.counts.total > 0 }
    if (countedStale.isNotEmpty()) return Freshness.STALE to countedStale.minOf { it.lastLiveWall }
    val stale = views.filter { it.fresh == Freshness.STALE }
    val anyRefreshing = views.any { it.fresh == Freshness.REFRESHING }
    if (!anyLive && !anyRefreshing && stale.isNotEmpty()) return Freshness.STALE to stale.minOf { it.lastLiveWall }
    if (anyRefreshing) return Freshness.REFRESHING to maxLive
    return Freshness.LIVE to maxLive
  }

  private fun nextTransitionAt(i: MergeInput, jsReceived: Boolean): Long? {
    val c = ArrayList<Long>()
    if (jsReceived) c += i.js!!.receivedElapsed + i.cfg.jsStaleMs + 1
    for (p in i.push.values) if (!p.summary.off) c += p.aliveUntilElapsed + 1
    if (i.channel.downSinceElapsed > 0) c += i.channel.downSinceElapsed + i.cfg.channelStaleMs + 1
    if (i.lastWakeAt > 0) c += i.lastWakeAt + i.cfg.wakeGraceMs + 1
    return c.filter { it > i.nowElapsed }.minOrNull()
  }

  /** JS 가 아는 host. hostList 가 있으면 그대로, 없으면(옛 JS) 항목의 serverId 로 근사한다. */
  private fun jsHostViews(snap: StatusSnapshot?): List<HostEntry> {
    if (snap == null) return emptyList()
    snap.hostList?.takeIf { it.isNotEmpty() }?.let { return it }
    val online = snap.hosts.online > 0
    return snap.items.map { it.serverId }.distinct().map { id ->
      val mine = snap.items.filter { it.serverId == id }
      StatusCounts(
        mine.count { it.group == Group.DECISION },
        mine.count { it.group == Group.REVIEW },
        mine.count { it.group == Group.RUNNING },
      ).let { HostEntry(id, mine.first().host, online, it) }
    }
  }

  private val ITEM_ORDER = compareBy<StatusItem>({ Group.ORDER.indexOf(it.group) }, { -it.since }, { it.serverId }, { it.agentId })
}

enum class Source { JS, PUSH }

/** AUTH: ntfy 가 401/403 으로 거절해 [NtfyChannel.AUTH_HOLD_MS] 동안 다시 붙지 않는다(설정이 바뀌면 채널을 새로 만든다). */
enum class ChannelState { OFF, CONNECTING, OPEN, BACKOFF, PAUSED, AUTH }

data class ChannelHealth(
  val state: ChannelState = ChannelState.OFF,
  val openSinceElapsed: Long = 0,
  /** OPEN 이면 0. 끊긴 뒤 처음 시각(소급 가능, 4.5). */
  val downSinceElapsed: Long = 0,
  val lastFrameElapsed: Long = 0,
  val failures: Int = 0,
  val frames: Long = 0,
  val messages: Long = 0,
  val reconnects: Long = 0,
  val replayed: Long = 0,
)

data class PushHostState(
  val summary: HostSummary,
  val receivedElapsed: Long,
  val aliveUntilElapsed: Long,
  val receivedWall: Long,
  val ntfyId: String,
)

/** receivedElapsed == 0 은 이 프로세스에서 받지 않은 저장본. */
data class JsView(val snap: StatusSnapshot, val receivedElapsed: Long, val receivedWall: Long)

data class MergeConfig(
  val hostStaleMs: Long = PushMerge.HOST_STALE_MS,
  val channelStaleMs: Long = PushMerge.CHANNEL_STALE_MS,
  val skewMs: Long = PushMerge.SKEW_MS,
  val jsStaleMs: Long = FreshnessRule.STALE_AFTER_MS,
  val wakeGraceMs: Long = FreshnessRule.WAKE_GRACE_MS,
)

data class MergeInput(
  val nowElapsed: Long,
  val nowWall: Long,
  val lastWakeAt: Long,
  val js: JsView?,
  val push: Map<String, PushHostState>,
  val channel: ChannelHealth,
  val cfg: MergeConfig = MergeConfig(),
)

data class HostView(
  val serverId: String,
  val label: String,
  val source: Source,
  val fresh: Freshness,
  val counts: StatusCounts,
  val lastLiveWall: Long,
)

data class MergeResult(
  val snapshot: StatusSnapshot,
  val freshness: Freshness,
  val hosts: List<HostView>,
  val lastLiveWall: Long,
  val nextTransitionAt: Long?,
)
