package sh.paseo.livestatus

import org.json.JSONArray
import org.json.JSONObject

/** JS 생산자(`packages/app/src/live-status/summary.ts`)와 같은 v1 스냅샷 계약. Android 의존 없음(JVM 테스트 대상). */
object Group {
  const val DECISION = "decision"
  const val REVIEW = "review"
  const val RUNNING = "running"
  val ORDER = listOf(DECISION, REVIEW, RUNNING)
}

data class StatusItem(
  val serverId: String,
  val agentId: String,
  val group: String,
  val kind: String,
  val title: String,
  val project: String,
  val detail: String,
  val host: String,
  val since: Long,
)

/**
 * 행의 보조 글: 프로젝트. 컴퓨터는 같은 이름의 프로젝트가 다른 컴퓨터에도 있어 구별이 안 될 때만 붙인다.
 * 프로젝트가 비면 컴퓨터를 쓴다.
 */
fun placeLabel(item: StatusItem, all: List<StatusItem>): String {
  val ambiguous = all.any { it.project == item.project && it.serverId != item.serverId }
  return listOf(item.project, if (ambiguous || item.project.isBlank()) item.host else "")
    .filter { it.isNotBlank() }.joinToString(" · ")
}

data class HostsSummary(val total: Int, val online: Int)

data class StatusCounts(val decision: Int, val review: Int, val running: Int) {
  val total: Int get() = decision + review + running
}

/** JS `hostList` 한 항목(선택 필드, plan 5.3). label 은 MAX_HOST 로 자른다. */
data class HostEntry(val serverId: String, val label: String, val online: Boolean, val counts: StatusCounts)

data class StatusSnapshot(
  val v: Int,
  val updatedAt: Long,
  val hosts: HostsSummary,
  val counts: StatusCounts,
  val items: List<StatusItem>,
  /** host별 건수. 옛 JS 는 보내지 않으므로 null 이면 항목으로 근사한다. */
  val hostList: List<HostEntry>? = null,
) {
  fun sameContent(other: StatusSnapshot) = copy(updatedAt = 0) == other.copy(updatedAt = 0)

  fun toJson(): String {
    val arr = JSONArray()
    for (i in items) {
      arr.put(
        JSONObject()
          .put("serverId", i.serverId).put("agentId", i.agentId).put("group", i.group).put("kind", i.kind)
          .put("title", i.title).put("project", i.project).put("detail", i.detail).put("host", i.host)
          .put("since", i.since),
      )
    }
    val o = JSONObject()
      .put("v", v)
      .put("updatedAt", updatedAt)
      .put("hosts", JSONObject().put("total", hosts.total).put("online", hosts.online))
      .put("counts", countsJson(counts))
      .put("items", arr)
    hostList?.let { list ->
      val hl = JSONArray()
      for (h in list) {
        hl.put(JSONObject().put("serverId", h.serverId).put("label", h.label).put("online", h.online).put("counts", countsJson(h.counts)))
      }
      o.put("hostList", hl)
    }
    return o.toString()
  }

  companion object {
    const val MAX_ITEMS = 30
    const val MAX_TITLE = 60
    const val MAX_PROJECT = 32
    const val MAX_DETAIL = 80
    const val MAX_HOST = 16

    val EMPTY = StatusSnapshot(1, 0, HostsSummary(0, 0), StatusCounts(0, 0, 0), emptyList())

    /**
     * v != 1, JSON 오류, 필수 필드(v·updatedAt·hosts·counts·items) 누락이면 null.
     * group 이 3종 밖이거나 serverId·agentId 가 빈 항목은 버린다. items 는 30개까지,
     * 문자열은 title 60 / project 32 / detail 80 / host 16 코드포인트로 다시 자른다. 음수는 0.
     */
    fun parse(json: String): StatusSnapshot? = try {
      val o = JSONObject(json)
      if (!o.has("v") || o.getInt("v") != 1) null
      else if (!o.has("updatedAt") || !o.has("hosts") || !o.has("counts") || !o.has("items")) null
      else {
        val h = o.getJSONObject("hosts")
        val c = o.getJSONObject("counts")
        val arr = o.getJSONArray("items")
        val items = ArrayList<StatusItem>()
        for (idx in 0 until arr.length()) {
          if (items.size >= MAX_ITEMS) break
          val it = arr.optJSONObject(idx) ?: continue
          val group = it.optString("group")
          if (group !in Group.ORDER) continue
          val serverId = it.optString("serverId").trim()
          val agentId = it.optString("agentId").trim()
          if (serverId.isEmpty() || agentId.isEmpty()) continue
          items += StatusItem(
            serverId = serverId,
            agentId = agentId,
            group = group,
            kind = it.optString("kind"),
            title = clip(it.optString("title"), MAX_TITLE),
            project = clip(it.optString("project"), MAX_PROJECT),
            detail = clip(it.optString("detail"), MAX_DETAIL),
            host = clip(it.optString("host"), MAX_HOST),
            since = it.optLong("since", 0L).coerceAtLeast(0L),
          )
        }
        val total = h.getInt("total").coerceAtLeast(0)
        StatusSnapshot(
          v = 1,
          updatedAt = o.getLong("updatedAt").coerceAtLeast(0L),
          hosts = HostsSummary(total, h.getInt("online").coerceIn(0, total)),
          counts = StatusCounts(
            c.optInt("decision", 0).coerceAtLeast(0),
            c.optInt("review", 0).coerceAtLeast(0),
            c.optInt("running", 0).coerceAtLeast(0),
          ),
          items = items,
          hostList = parseHostList(o.optJSONArray("hostList")),
        )
      }
    } catch (_: Exception) {
      null
    }

    private fun countsJson(c: StatusCounts) =
      JSONObject().put("decision", c.decision).put("review", c.review).put("running", c.running)

    /** 배열이 아니면 null. serverId 가 빈 항목·같은 serverId 의 두 번째 항목은 건너뛴다. */
    private fun parseHostList(arr: JSONArray?): List<HostEntry>? {
      if (arr == null) return null
      val out = ArrayList<HostEntry>()
      for (idx in 0 until arr.length()) {
        val h = arr.optJSONObject(idx) ?: continue
        val id = h.optString("serverId").trim()
        if (id.isEmpty() || out.any { it.serverId == id }) continue
        val c = h.optJSONObject("counts")
        out += HostEntry(
          serverId = id,
          label = clip(h.optString("label"), MAX_HOST),
          online = h.optBoolean("online", false),
          counts = StatusCounts(
            (c?.optInt("decision", 0) ?: 0).coerceAtLeast(0),
            (c?.optInt("review", 0) ?: 0).coerceAtLeast(0),
            (c?.optInt("running", 0) ?: 0).coerceAtLeast(0),
          ),
        )
      }
      return out
    }

    /** 공백류를 한 칸으로 접고, 코드포인트 기준 max 를 넘으면 (max-1)자 + "…" (총 max 자). */
    fun clip(value: String, max: Int): String {
      val folded = value.trim().replace(Regex("\\s+"), " ")
      val count = folded.codePointCount(0, folded.length)
      if (count <= max) return folded
      val end = folded.offsetByCodePoints(0, max - 1)
      return folded.substring(0, end) + "…"
    }
  }
}

enum class Freshness { LIVE, REFRESHING, STALE, NO_SOURCE }

object FreshnessRule {
  /** JS 60초 tick 2회 누락 + 여유. */
  const val STALE_AFTER_MS = 150_000L
  /** 화면 켠 직후 회색 깜빡임 방지. */
  const val WAKE_GRACE_MS = 4_000L

  /** 시각은 모두 elapsedRealtime 기준. lastSourceAt == 0 은 이 프로세스에서 원천이 말한 적 없음. */
  fun of(now: Long, lastSourceAt: Long, lastWakeAt: Long, hosts: HostsSummary): Freshness = when {
    lastSourceAt == 0L -> Freshness.NO_SOURCE
    now - lastSourceAt <= STALE_AFTER_MS && (hosts.online > 0 || hosts.total == 0) -> Freshness.LIVE
    lastWakeAt > 0L && now - lastWakeAt <= WAKE_GRACE_MS -> Freshness.REFRESHING
    else -> Freshness.STALE
  }

  /** 지금 freshness 가 바뀌게 되는 다음 시각(elapsedRealtime). 없으면 null. */
  fun nextTransitionAt(now: Long, lastSourceAt: Long, lastWakeAt: Long, hosts: HostsSummary): Long? {
    if (lastSourceAt == 0L) return null
    val candidates = mutableListOf<Long>()
    if (hosts.online > 0 || hosts.total == 0) candidates += lastSourceAt + STALE_AFTER_MS + 1
    if (lastWakeAt > 0L) candidates += lastWakeAt + WAKE_GRACE_MS + 1
    return candidates.filter { it > now }.minOrNull()
  }
}

/** 표면 전달 속도 제한. 마지막 전달 후 minIntervalMs 가 지났으면 0, 아니면 남은 시간. */
class FanoutThrottle(private val minIntervalMs: Long, private val clock: () -> Long) {
  private var lastAt = Long.MIN_VALUE

  fun delayMs(): Long {
    if (lastAt == Long.MIN_VALUE) return 0
    val elapsed = clock() - lastAt
    return if (elapsed >= minIntervalMs) 0 else minIntervalMs - elapsed
  }

  fun mark() {
    lastAt = clock()
  }
}
