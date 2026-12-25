package sh.paseo.livestatus.push

import org.json.JSONArray
import org.json.JSONObject
import sh.paseo.livestatus.Group
import sh.paseo.livestatus.StatusCounts
import sh.paseo.livestatus.StatusItem
import sh.paseo.livestatus.StatusSnapshot

/**
 * publisher(`packages/app/src/live-status/push/host-summary.ts`)가 ntfy 메시지 본문으로 보내는 host 요약 v1.
 * 계약은 `run/plan-screenoff/plan.md` 3.1, 공유 fixture 는 `src/test/resources/fixtures/push-host-*.json`.
 * Android 의존 없음(JVM 테스트 대상).
 */
data class HostSummary(
  val sid: String,
  val boot: String,
  val seq: Long,
  val at: Long,
  val hb: Boolean,
  val off: Boolean,
  val h: String,
  val counts: StatusCounts,
  /** serverId=sid, host=h 로 풀어 쓴 항목. 그룹 이름은 [Group] 의 긴 이름. */
  val items: List<StatusItem>,
) {
  companion object {
    const val TYPE = "paseo.ls.host"

    private val GROUPS = mapOf("d" to Group.DECISION, "r" to Group.REVIEW, "n" to Group.RUNNING)

    /**
     * `t`·`v` 가 다르거나 JSON 오류, 필수 필드(sid·boot·seq·at·c[3]·i) 누락이면 null.
     * 받아들일 때는 [StatusSnapshot.parse] 와 같은 관용 규칙을 쓴다: 음수 건수는 0, 항목은 30개까지,
     * `a` 가 비었거나 모르는 `g` 인 항목은 건너뛰고, 문자열은 v1 스냅샷 상한으로 다시 자른다.
     */
    fun parse(message: String): HostSummary? = try {
      val o = JSONObject(message)
      val sid = o.optString("sid").trim()
      val boot = o.optString("boot").trim()
      val c = o.optJSONArray("c")
      val arr = o.optJSONArray("i")
      when {
        o.optString("t") != TYPE -> null
        !o.has("v") || o.optInt("v", -1) != 1 -> null
        sid.isEmpty() || boot.isEmpty() -> null
        !o.has("seq") || !o.has("at") -> null
        c == null || c.length() != 3 || arr == null -> null
        else -> {
          val host = StatusSnapshot.clip(o.optString("h"), StatusSnapshot.MAX_HOST)
          HostSummary(
            sid = sid,
            boot = boot,
            seq = o.getLong("seq"),
            at = o.getLong("at").coerceAtLeast(0L),
            hb = o.optBoolean("hb", false),
            off = o.optBoolean("off", false),
            h = host,
            counts = StatusCounts(count(c, 0), count(c, 1), count(c, 2)),
            items = items(arr, sid, host),
          )
        }
      }
    } catch (_: Exception) {
      null
    }

    private fun count(c: JSONArray, idx: Int) = c.optInt(idx, 0).coerceAtLeast(0)

    private fun items(arr: JSONArray, sid: String, host: String): List<StatusItem> {
      val out = ArrayList<StatusItem>()
      for (idx in 0 until arr.length()) {
        if (out.size >= StatusSnapshot.MAX_ITEMS) break
        val it = arr.optJSONObject(idx) ?: continue
        val agentId = it.optString("a").trim()
        val group = GROUPS[it.optString("g")] ?: continue
        if (agentId.isEmpty()) continue
        out += StatusItem(
          serverId = sid,
          agentId = agentId,
          group = group,
          kind = it.optString("k"),
          title = StatusSnapshot.clip(it.optString("ti"), StatusSnapshot.MAX_TITLE),
          project = StatusSnapshot.clip(it.optString("p"), StatusSnapshot.MAX_PROJECT),
          detail = StatusSnapshot.clip(it.optString("d"), StatusSnapshot.MAX_DETAIL),
          host = host,
          since = it.optLong("s", 0L).coerceAtLeast(0L),
        )
      }
      return out
    }
  }
}

/**
 * ntfy WebSocket 프레임 하나(`{"id","time","event","topic","message"}`).
 * `summary` 는 event 가 message 이고 본문이 우리 형식일 때만 채운다.
 */
data class NtfyEvent(
  val id: String,
  val timeSec: Long,
  val event: String,
  val topic: String,
  val message: String?,
  val summary: HostSummary?,
) {
  companion object {
    const val OPEN = "open"
    const val KEEPALIVE = "keepalive"
    const val MESSAGE = "message"

    /** JSON 이 아니거나 `event` 가 없으면 null. 모르는 event 는 그대로 돌려준다(카운터용). */
    fun parse(frame: String): NtfyEvent? = try {
      val o = JSONObject(frame)
      val event = o.optString("event")
      if (event.isEmpty()) null
      else {
        val message = if (o.has("message")) o.optString("message") else null
        NtfyEvent(
          id = o.optString("id"),
          timeSec = o.optLong("time", 0L),
          event = event,
          topic = o.optString("topic"),
          message = message,
          summary = if (event == MESSAGE && message != null) HostSummary.parse(message) else null,
        )
      }
    } catch (_: Exception) {
      null
    }
  }
}
