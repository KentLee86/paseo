package sh.paseo.livestatus

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** 잠금 화면 설정 세 개. 저장은 [LiveStatusPrefs.lock]. */
data class LockPrefs(
  val detailFull: Boolean = true,
  val promote: String = "active",
  val notificationStyle: String = STYLE_PICKER,
) {
  val normalizedStyle: String get() = if (notificationStyle == STYLE_LIVE_UPDATE) STYLE_LIVE_UPDATE else STYLE_PICKER
  val isPickerStyle: Boolean get() = normalizedStyle == STYLE_PICKER

  companion object {
    const val STYLE_PICKER = "picker"
    const val STYLE_LIVE_UPDATE = "live_update"
    fun resolveStyle(saved: String?, sdk: Int): String =
      saved?.takeIf { it in NOTIFICATION_STYLE_VALUES }
        ?: if (sdk >= 36) STYLE_LIVE_UPDATE else STYLE_PICKER

    val PROMOTE_VALUES = setOf("active", "decision", "off")
    val NOTIFICATION_STYLE_VALUES = setOf(STYLE_PICKER, STYLE_LIVE_UPDATE)
  }
}

enum class Accent { DECISION, REVIEW, RUNNING, IDLE }

/** 알림·위젯이 보는 신선도. 통합 지침 2: LIVE·REFRESHING → NORMAL, STALE → STALE, NO_SOURCE → NO_SOURCE. */
enum class LockState { NORMAL, STALE, NO_SOURCE }

data class Target(val serverId: String, val agentId: String)

/** 알림 펼침 목록의 한 줄. 색 점 → 제목(굵게) → 보조 글(작게). */
data class NotifLine(val dot: String, val title: String, val extra: String) {
  val plain: String get() = "$dot $title" + (if (extra.isEmpty()) "" else "  $extra")
}

data class RowModel(
  val target: Target,
  val group: String,
  val isError: Boolean,
  val notifLine: NotifLine,
  /** 제목. 위젯 1줄·알림 버튼. */
  val title: String,
  /** 위젯 2줄: "{detail} · {프로젝트}". */
  val line2: String,
)

/** 펼침 커스텀 알림(`picker`)의 작업자 선택 한 줄. */
data class NotifPickerRow(
  val slotIndex: Int,
  val requestCode: Int,
  val target: Target,
  val group: String,
  val isError: Boolean,
  val title: String,
  val meta: String,
) {
  val intentKey: String get() = "agent:${target.serverId}|${target.agentId}"
}

/** 커스텀 알림(`picker`)의 접힘·펼침 표시 계획. */
data class NotifPickerPlan(
  val collapsedCounts: Boolean,
  val collapsedText: String?,
  val collapsedSubText: String?,
  val expandable: Boolean,
  val rows: List<NotifPickerRow>,
  val footerText: String?,
  val unusedRequestCodes: List<Int>,
)

/**
 * 발행된 picker 슬롯(`300..304, 310, 311`)의 `PendingIntent` 핸들을 보관하고,
 * 미사용 슬롯·동일 슬롯의 다른 `agentUri` 교체·모드 전환·서비스 종료 시 이전 핸들을 명시 취소한다.
 * Android `FLAG_NO_CREATE`는 `Intent.filterEquals`(`Uri` 포함)가 다르면 조회되지 않으므로 핸들을 직접 관리한다.
 */
internal class PickerIntentTracker<T>(private val onCancel: (T) -> Unit) {
  private data class Entry<T>(val key: String, val handle: T)
  private val active = HashMap<Int, Entry<T>>()

  @get:Synchronized
  val activeRequestCodes: Set<Int> get() = active.keys.toSet()

  /** [desiredKeys] 에 없거나 대상 키(`agentUri`)가 달라진 기존 슬롯 핸들을 먼저 취소한다. */
  @Synchronized
  fun prepare(desiredKeys: Map<Int, String>) {
    val staleCodes = active.entries
      .filter { (code, entry) -> desiredKeys[code] != entry.key }
      .map { it.key }
    for (code in staleCodes) {
      active.remove(code)?.let { onCancel(it.handle) }
    }
  }

  /** 새로 생성·갱신한 슬롯 핸들을 기록한다. */
  @Synchronized
  fun record(code: Int, key: String, handle: T) {
    val prev = active.put(code, Entry(key, handle))
    if (prev != null && prev.key != key && prev.handle !== handle) {
      onCancel(prev.handle)
    }
  }

  /** 모든 보관 슬롯 핸들을 취소하고 비운다. */
  @Synchronized
  fun cancelAll() {
    val handles = active.values.map { it.handle }
    active.clear()
    handles.forEach(onCancel)
  }
}

/** 스냅샷 → 알림·위젯 표시 모델. 순수 Kotlin(JVM 단위 테스트 대상). */
data class LockPresentation(
  val decision: Int,
  val review: Int,
  val running: Int,
  val title: String,
  val text: String,
  /** 알림 펼침 목록. null 이면 목록 없음. */
  val lines: List<NotifLine>?,
  /** 목록에 못 들어간 건수 줄("외 2건"). */
  val moreLine: String?,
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
  val notificationStyle: String,
  val picker: NotifPickerPlan,
  val signature: String,
) {
  val total: Int get() = decision + review + running
  val bigText: String? get() = lines?.let { l -> (l.map { it.plain } + listOfNotNull(moreLine)).joinToString("\n") }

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
    const val PICKER_ROW_REQ_BASE = 300
    const val PICKER_FOOTER_REQ = 310
    const val PICKER_HEADER_REQ = 311
    const val PICKER_MAX_HEIGHT_DP = 236f
    val PICKER_ROW_REQ_CODES: List<Int> = (0 until MAX_LINES).map { PICKER_ROW_REQ_BASE + it }
    val ALL_PICKER_REQ_CODES: Set<Int> =
      (PICKER_ROW_REQ_CODES + listOf(PICKER_FOOTER_REQ, PICKER_HEADER_REQ)).toSet()

    /**
     * 펼침 커스텀 알림(`livestatus_notif_expanded`)의 예상 높이(dp).
     * 시스템 커스텀 확장 한도(`252dp`) 대비 OEM 헤더·패딩 여유(`16dp`)를 남겨 [PICKER_MAX_HEIGHT_DP](`236dp`) 이하로 제한한다.
     */
    fun notifPickerHeightDp(rows: Int, fontScale: Float, hasFooter: Boolean): Float {
      if (rows <= 0) return 0f
      val s = fontScale.coerceIn(0.85f, 2.0f)
      val header = maxOf(22f, 4f + 18f * s)
      val row = maxOf(36f, 14f + 22f * s)
      val footer = if (hasFooter) maxOf(28f, 10f + 16f * s) else 0f
      return header + rows * row + footer
    }

    /** [totalItems]와 [fontScale]에서 [PICKER_MAX_HEIGHT_DP](`236dp`) 안에 들어가는 최대 행 수(`1..MAX_LINES`, 0건이면 `0`). */
    fun notifPickerVisibleRows(totalItems: Int, fontScale: Float): Int {
      if (totalItems <= 0) return 0
      val cap = minOf(totalItems, MAX_LINES)
      for (n in cap downTo 1) {
        if (notifPickerHeightDp(n, fontScale, hasFooter = totalItems > n) <= PICKER_MAX_HEIGHT_DP) {
          return n
        }
      }
      return 1
    }

    /**
     * 위젯에 항목 [rows] 줄이 잘리지 않고 들어가는 최소 높이(dp). livestatus_widget_medium·row 의 치수에서 나온다:
     * 고정 여백 40 + 타일·꼬리줄 글 67sp + 줄마다 여백 6 + 글 40sp. 글 높이는 한글 글꼴의 줄 높이를 잰 값에서 올림했다.
     */
    fun widgetMinHeightDp(rows: Int, fontScale: Float): Float = 40f + 67f * fontScale + rows * (6f + 40f * fontScale)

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

    /** Paseo 의 상태 색(호박·빨강·녹색·파랑)에 가장 가까운 이모지. 알림 제목은 글자색을 잃는 화면이 있어 이모지를 쓴다. */
    fun dot(group: String, isError: Boolean): String = when {
      isError -> "🔴"
      group == Group.DECISION -> "🟠"
      group == Group.REVIEW -> "🟢"
      else -> "🔵"
    }

    /** 알림 한 줄에 들어가는 폭(한글 한 글자 = 1). 384dp 폭 화면·글꼴 1.0 기준. */
    const val LINE_UNITS = 20f
    private const val EXTRA_SCALE = 0.86f

    /** 어림 글자 폭. 한글·한자·이모지 1, 공백 0.3, 그 밖(영문·숫자·기호) 0.58. */
    internal fun widthUnits(s: String): Float =
      s.codePoints().toArray().fold(0f) { w, cp -> w + charUnits(cp) }

    private fun charUnits(cp: Int) = when {
      cp == ' '.code -> 0.3f
      cp >= 0x1100 -> 1f
      else -> 0.58f
    }

    /** 폭 [max] 를 넘으면 뒤를 자르고 "…" 를 붙인다. */
    internal fun clipUnits(s: String, max: Float): String {
      if (widthUnits(s) <= max) return s
      var used = charUnits('…'.code)
      val out = StringBuilder()
      for (cp in s.codePoints().toArray()) {
        used += charUnits(cp)
        if (used > max) break
        out.appendCodePoint(cp)
      }
      return out.toString().trimEnd() + "…"
    }

    /**
     * 알림 목록의 한 줄. 줄바꿈이 생기지 않게 [units] 안에서 자른다.
     * 결정의 요청 종류와 "오류"는 1차 정보라 제목을 줄여서라도 남기고, 프로젝트는 제목이 다 들어가고 남을 때만 붙인다.
     */
    internal fun notifLine(item: StatusItem, project: String, units: Float): NotifLine {
      val dot = dot(item.group, item.kind == "error")
      val title = item.title.ifBlank { item.project }
      val free = units - 1f - 0.3f
      fun cost(extra: String) = 0.6f + widthUnits(extra) * EXTRA_SCALE
      val state = when {
        item.group == Group.DECISION -> kindLabel(item.kind)
        item.kind == "error" -> "오류"
        else -> ""
      }
      if (state.isNotEmpty()) return NotifLine(dot, clipUnits(title, free - cost(state)), state)
      val fits = project.isNotBlank() && project != title && widthUnits(title) + cost(project) <= free
      return NotifLine(dot, clipUnits(title, free), if (fits) project else "")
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
      /** 시스템 글꼴 배율. 클수록 알림 한 줄에 들어가는 글자가 준다. */
      fontScale: Float = 1f,
    ): LockPresentation {
      val state = if (s.updatedAt <= 0L) LockState.NO_SOURCE else stateOf(freshness)
      val d = s.counts.decision
      val r = s.counts.review
      val g = s.counts.running
      val total = d + r + g
      val hhmm = SimpleDateFormat("HH:mm", Locale.KOREA).apply { timeZone = zone }

      val sorted = s.items.sortedBy { Group.ORDER.indexOf(it.group) }
      val validItems = sorted.filter { it.serverId.isNotBlank() && it.agentId.isNotBlank() }
      fun rowOf(it: StatusItem): RowModel {
        val detail = it.detail.ifBlank { kindLabel(it.kind) }
        val place = placeLabel(it, s.items)
        return RowModel(
          target = Target(it.serverId.trim(), it.agentId.trim()),
          group = it.group,
          isError = it.kind == "error",
          notifLine = notifLine(it, it.project, LINE_UNITS / fontScale),
          title = it.title.ifBlank { it.project },
          line2 = listOf(detail, place).filter { p -> p.isNotBlank() }.joinToString(" · "),
        )
      }
      val rows = validItems.take(MAX_LINES).map(::rowOf)

      val countsTitle = listOfNotNull(
        if (d > 0) "🟠 결정 $d" else null,
        if (r > 0) "🟢 리뷰 $r" else null,
        if (g > 0) "🔵 진행 $g" else null,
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
        // 접힌 알림의 한 줄은 시스템이 화면 폭에 맞춰 자른다. 제목이 앞에 온다.
        rows.isNotEmpty() -> validItems.first().let { listOf(it.title.ifBlank { it.project }, it.detail.ifBlank { kindLabel(it.kind) }).joinToString(" · ") }
        else -> countsTitle
      }
      val lines = if (state != LockState.NO_SOURCE && prefs.detailFull && rows.isNotEmpty()) rows.map { it.notifLine } else null
      val moreLine = if (lines != null && total > rows.size) "외 ${total - rows.size}건" else null

      val staleBase = if (lastLiveMs > 0L) lastLiveMs else s.updatedAt
      val staleLabel = if (state == LockState.STALE && staleBase > 0L) "연결 끊김 · ${hhmm.format(Date(staleBase))} 기준" else null
      // 컴퓨터 대수(3차)는 넣지 않는다. Android 17 의 승격 알림은 이 글에 목록 위 한 줄을 통째로 쓴다. 패널 머리에 있다.
      val subText = if (state == LockState.STALE) staleLabel else null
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
      val notificationStyle = prefs.normalizedStyle
      val promote = !prefs.isPickerStyle && state == LockState.NORMAL && when (prefs.promote) {
        "active" -> total > 0
        "decision" -> d > 0
        else -> false
      }
      val primaryItem = if (state == LockState.NO_SOURCE) null
      else validItems.firstOrNull { it.group == Group.DECISION } ?: validItems.firstOrNull { it.group == Group.REVIEW }
      val urgent = validItems.filter { it.group == Group.DECISION || it.group == Group.REVIEW }
      val secondary = if (prefs.detailFull && state != LockState.NO_SOURCE) urgent.getOrNull(1)?.let(::rowOf) else null
      val decisionItems = validItems.filter { it.group == Group.DECISION }
      val whenMs = decisionItems.minOfOrNull { it.since }?.takeIf { it > 0L } ?: s.updatedAt.takeIf { it > 0L } ?: nowMs
      val decisionKeys = decisionItems.map { "${it.serverId.trim()}|${it.agentId.trim()}" }.toSet()
      val primary = primaryItem?.let { Target(it.serverId.trim(), it.agentId.trim()) }

      val collapsedCounts = state != LockState.NO_SOURCE && total > 0
      val collapsedText = when {
        state == LockState.NO_SOURCE -> "$WAITING_TITLE · $WAITING_SHORT"
        total == 0 -> ALL_CLEAR
        else -> null
      }
      val collapsedSubText = if (state == LockState.STALE) staleLabel else null
      val pickerExpandable = state != LockState.NO_SOURCE && total > 0 && prefs.detailFull && validItems.isNotEmpty()
      val pickerLimit = if (pickerExpandable) notifPickerVisibleRows(maxOf(total, validItems.size), fontScale) else 0
      val pickerRows = if (pickerExpandable) {
        validItems.take(pickerLimit).mapIndexed { idx, it ->
          val rowTitle = it.title.ifBlank { it.project }
          val isErr = it.kind == "error"
          val meta = when {
            it.group == Group.DECISION -> kindLabel(it.kind)
            isErr -> "오류"
            else -> placeLabel(it, s.items).takeIf { p -> p != rowTitle } ?: ""
          }
          NotifPickerRow(
            slotIndex = idx,
            requestCode = PICKER_ROW_REQ_BASE + idx,
            target = Target(it.serverId.trim(), it.agentId.trim()),
            group = it.group,
            isError = isErr,
            title = rowTitle,
            meta = meta,
          )
        }
      } else {
        emptyList()
      }
      val pickerFooter = if (pickerExpandable && total > pickerRows.size) {
        "외 ${total - pickerRows.size}건 · Paseo 열기"
       } else {
        null
      }
      val usedPickerRowCodes = pickerRows.map { it.requestCode }.toSet()
      val picker = NotifPickerPlan(
        collapsedCounts = collapsedCounts,
        collapsedText = collapsedText,
        collapsedSubText = collapsedSubText,
        expandable = pickerExpandable,
        rows = pickerRows,
        footerText = pickerFooter,
        unusedRequestCodes = PICKER_ROW_REQ_CODES.filter { it !in usedPickerRowCodes },
      )

      val signature = listOf(
        d, r, g, title, text, lines, moreLine, subText, chip, accent, promote, primary, secondary?.target,
        rows.map { it.title + "\u0002" + it.line2 + "\u0002" + it.isError }, state, staleLabel, prefs.detailFull, enabled,
        notificationStyle, picker.collapsedCounts, picker.collapsedText, picker.collapsedSubText, picker.expandable,
        picker.footerText,
        picker.rows.map {
          "${it.requestCode}\u0002${it.target.serverId}\u0002${it.target.agentId}\u0002${it.group}\u0002${it.isError}\u0002${it.title}\u0002${it.meta}"
        },
      ).joinToString("\u0001")

      return LockPresentation(
        decision = d, review = r, running = g,
        title = title, text = text, lines = lines, moreLine = moreLine, subText = subText, chip = chip, accent = accent,
        whenMs = whenMs, promote = promote, primary = primary, secondary = secondary, rows = rows,
        state = state, staleLabel = staleLabel, detailFull = prefs.detailFull, enabled = enabled,
        decisionKeys = decisionKeys, notificationStyle = notificationStyle, picker = picker, signature = signature,
      )
    }
  }
}
