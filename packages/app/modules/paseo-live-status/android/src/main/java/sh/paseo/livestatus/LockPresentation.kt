package sh.paseo.livestatus

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** 잠금 화면 설정 두 개. 저장은 [LiveStatusPrefs.lock]. */
data class LockPrefs(val detailFull: Boolean = true, val promote: String = "active") {
  companion object {
    val PROMOTE_VALUES = setOf("active", "decision", "off")
  }
}

enum class Accent { DECISION, REVIEW, RUNNING, IDLE }

/** 알림·위젯이 보는 신선도. 통합 지침 2: LIVE·REFRESHING → NORMAL, STALE → STALE, NO_SOURCE → NO_SOURCE. */
enum class LockState { NORMAL, STALE, NO_SOURCE }

data class Target(val serverId: String, val agentId: String)

data class RowModel(
  val target: Target,
  val group: String,
  val isError: Boolean,
  /** 알림 줄: "{detail} · {project}" (자른 뒤). */
  val notifLine: String,
  /** "14:30" | "12/20" | null(진행). */
  val timeLabel: String?,
  /** 위젯 1줄: "{project} · {title}". */
  val line1: String,
  /** 위젯 2줄: "{detail} · {host}". */
  val line2: String,
  val project: String,
)

/** 스냅샷 → 알림·위젯 표시 모델. 순수 Kotlin(JVM 단위 테스트 대상). */
data class LockPresentation(
  val decision: Int,
  val review: Int,
  val running: Int,
  val title: String,
  val text: String,
  val bigText: String?,
  val subText: String?,
  val chip: String?,
  val accent: Accent,
  val whenMs: Long,
  val promote: Boolean,
  val primary: Target?,
  val secondary: RowModel?,
  val rows: List<RowModel>,
  val state: LockState,
  val staleLabel: String?,
  val detailFull: Boolean,
  val enabled: Boolean,
  val decisionKeys: Set<String>,
  val signature: String,
) {
  val total: Int get() = decision + review + running

  /** 위젯 꼬리줄. 없으면 null. */
  fun widgetFooter(shownRows: Int): String? {
    val parts = mutableListOf<String>()
    when {
      !enabled -> parts += OFF_TAP
      state == LockState.NO_SOURCE -> parts += WAITING_SHORT
      state == LockState.STALE -> staleLabel?.let { parts += it }
    }
    if (total == 0 && state != LockState.NO_SOURCE) parts += ALL_CLEAR
    else if (detailFull && total > shownRows && shownRows > 0) parts += "외 ${total - shownRows}건"
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
  }

  companion object {
    const val MAX_LINES = 5
    const val WAITING_TITLE = "Paseo 연결 대기 중"
    const val WAITING_TEXT = "앱을 열면 진행 상황이 표시됩니다"
    const val WAITING_SHORT = "앱을 열면 표시됩니다"
    const val ALL_CLEAR = "모두 처리됨"
    const val ALL_CLEAR_TEXT = "결정·리뷰할 채팅이 없습니다"
    const val COUNTS_ONLY_TEXT = "Paseo를 열어 확인하세요"
    const val OFF_TAP = "꺼짐 · 눌러서 열기"

    fun stateOf(f: Freshness): LockState = when (f) {
      Freshness.LIVE, Freshness.REFRESHING -> LockState.NORMAL
      Freshness.STALE -> LockState.STALE
      Freshness.NO_SOURCE -> LockState.NO_SOURCE
    }

    fun kindLabel(kind: String): String = when (kind) {
      "permission" -> "권한 요청"
      "question" -> "질문"
      "plan" -> "계획 승인"
      "finished" -> "완료"
      "error" -> "오류로 중단"
      "running" -> "진행 중"
      "waiting" -> "대기 중"
      else -> kind
    }

    fun dot(group: String, isError: Boolean): String = when {
      isError -> "🔴"
      group == Group.DECISION -> "🟠"
      group == Group.REVIEW -> "🔵"
      else -> "🟢"
    }

    private fun n(x: Int) = if (x > 99) "99+" else "$x"

    /** 코드포인트 기준으로 자른다(이모지가 반으로 갈리지 않게). */
    fun clip(s: String, max: Int): String {
      val count = s.codePointCount(0, s.length)
      if (count <= max) return s
      return s.substring(0, s.offsetByCodePoints(0, max - 1)) + "…"
    }

    fun of(
      s: StatusSnapshot,
      nowMs: Long,
      prefs: LockPrefs,
      freshness: Freshness,
      zone: TimeZone = TimeZone.getDefault(),
      enabled: Boolean = true,
      /** 마지막으로 LIVE 였던 벽시계 시각. STALE 의 "HH:mm 기준" 은 알약 꼬리와 같은 기준을 쓴다. 0 이면 updatedAt. */
      lastLiveMs: Long = 0L,
    ): LockPresentation {
      val state = if (s.updatedAt <= 0L) LockState.NO_SOURCE else stateOf(freshness)
      val d = s.counts.decision
      val r = s.counts.review
      val g = s.counts.running
      val total = d + r + g
      val hhmm = SimpleDateFormat("HH:mm", Locale.KOREA).apply { timeZone = zone }
      val md = SimpleDateFormat("M/d", Locale.KOREA).apply { timeZone = zone }
      val today = Calendar.getInstance(zone).apply { timeInMillis = nowMs }
      fun timeOf(ms: Long): String {
        val c = Calendar.getInstance(zone).apply { timeInMillis = ms }
        val same = c.get(Calendar.YEAR) == today.get(Calendar.YEAR) && c.get(Calendar.DAY_OF_YEAR) == today.get(Calendar.DAY_OF_YEAR)
        return (if (same) hhmm else md).format(Date(ms))
      }

      val sorted = s.items.sortedBy { Group.ORDER.indexOf(it.group) }
      fun rowOf(it: StatusItem): RowModel {
        val detail = it.detail.ifBlank { kindLabel(it.kind) }
        val isError = it.kind == "error"
        return RowModel(
          target = Target(it.serverId, it.agentId),
          group = it.group,
          isError = isError,
          notifLine = "${clip(detail, 24)} · ${clip(it.project, 14)}",
          timeLabel = if (it.group == Group.RUNNING || it.since <= 0L) null else timeOf(it.since),
          line1 = listOf(it.project, it.title).filter { p -> p.isNotBlank() }.joinToString(" · "),
          line2 = listOf(detail, it.host).filter { p -> p.isNotBlank() }.joinToString(" · "),
          project = it.project,
        )
      }
      val rows = sorted.take(MAX_LINES).map(::rowOf)

      val countsTitle = listOfNotNull(
        if (d > 0) "🟠 결정 $d" else null,
        if (r > 0) "🔵 리뷰 $r" else null,
        if (g > 0) "🟢 진행 $g" else null,
      ).joinToString(" · ")

      val title = when {
        state == LockState.NO_SOURCE -> WAITING_TITLE
        total == 0 -> ALL_CLEAR
        else -> countsTitle
      }
      val text = when {
        state == LockState.NO_SOURCE -> WAITING_TEXT
        total == 0 -> ALL_CLEAR_TEXT
        !prefs.detailFull -> COUNTS_ONLY_TEXT
        rows.isNotEmpty() -> rows.first().notifLine
        else -> countsTitle
      }
      val bigText = if (state != LockState.NO_SOURCE && prefs.detailFull && rows.isNotEmpty()) {
        buildList {
          rows.forEach { row -> add("${dot(row.group, row.isError)} ${row.notifLine}" + (row.timeLabel?.let { "  $it" } ?: "")) }
          if (total > rows.size) add("외 ${total - rows.size}건")
        }.joinToString("\n")
      } else null

      val staleBase = if (lastLiveMs > 0L) lastLiveMs else s.updatedAt
      val staleLabel = if (state == LockState.STALE && staleBase > 0L) "연결 끊김 · ${hhmm.format(Date(staleBase))} 기준" else null
      val subText = when (state) {
        LockState.STALE -> staleLabel
        LockState.NO_SOURCE -> null
        LockState.NORMAL -> if (s.hosts.total > 0 && s.hosts.online < s.hosts.total) "연결 ${s.hosts.online}/${s.hosts.total}" else null
      }
      val accent = when {
        state != LockState.NORMAL -> Accent.IDLE
        d > 0 -> Accent.DECISION
        r > 0 -> Accent.REVIEW
        g > 0 -> Accent.RUNNING
        else -> Accent.IDLE
      }
      val chip = when {
        state == LockState.NO_SOURCE -> null
        d > 0 -> "결정 ${n(d)}"
        r > 0 -> "리뷰 ${n(r)}"
        g > 0 -> "진행 ${n(g)}"
        else -> null
      }
      val promote = state == LockState.NORMAL && when (prefs.promote) {
        "active" -> total > 0
        "decision" -> d > 0
        else -> false
      }
      val primaryItem = if (state == LockState.NO_SOURCE) null
      else sorted.firstOrNull { it.group == Group.DECISION } ?: sorted.firstOrNull { it.group == Group.REVIEW }
      val urgent = sorted.filter { it.group == Group.DECISION || it.group == Group.REVIEW }
      val secondary = if (prefs.detailFull && state != LockState.NO_SOURCE) urgent.getOrNull(1)?.let(::rowOf) else null
      val decisionItems = s.items.filter { it.group == Group.DECISION }
      val whenMs = decisionItems.minOfOrNull { it.since }?.takeIf { it > 0L } ?: s.updatedAt.takeIf { it > 0L } ?: nowMs
      val decisionKeys = decisionItems.map { "${it.serverId}|${it.agentId}" }.toSet()
      val primary = primaryItem?.let { Target(it.serverId, it.agentId) }

      val signature = listOf(
        d, r, g, title, text, bigText, subText, chip, accent, promote, primary, secondary?.target,
        rows.map { it.line1 + "\u0002" + it.line2 + "\u0002" + it.isError }, state, staleLabel, prefs.detailFull, enabled,
      ).joinToString("\u0001")

      return LockPresentation(
        decision = d, review = r, running = g,
        title = title, text = text, bigText = bigText, subText = subText, chip = chip, accent = accent,
        whenMs = whenMs, promote = promote, primary = primary, secondary = secondary, rows = rows,
        state = state, staleLabel = staleLabel, detailFull = prefs.detailFull, enabled = enabled,
        decisionKeys = decisionKeys, signature = signature,
      )
    }
  }
}
