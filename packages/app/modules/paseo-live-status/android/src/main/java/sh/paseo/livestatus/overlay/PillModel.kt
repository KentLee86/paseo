package sh.paseo.livestatus.overlay

import sh.paseo.livestatus.Freshness
import sh.paseo.livestatus.Group
import sh.paseo.livestatus.StatusSnapshot

enum class PillMode { DECISION, NORMAL, CLEAR, STALE }

data class PillModel(
  val mode: PillMode,
  val decision: Int,
  val review: Int,
  val running: Int,
  /** DECISION 의 한 줄("플로팅 창 POC · 권한 요청"). 폭이 모자라면 뒤(요청 종류)부터 잘린다. 잠깐 나온 동안은 [withChange]. */
  val headline: String?,
  /** STALE 의 꼬리("12분" 또는 "열기"). */
  val tail: String?,
  /** 맨 위 결정 항목 키. 바뀌면 맥동을 다시 시작한다. */
  val topDecisionKey: String?,
  val description: String,
)

/** 잠깐 나온 동안 바뀐 채팅을 한 줄로 보여준다. 끊김 표시에는 넣지 않는다. */
fun PillModel.withChange(line: String?): PillModel = if (line == null || mode == PillMode.STALE) this else copy(headline = line)

/** 알약·패널 문구. 런타임은 리소스(values / values-ko)에서, 단위 테스트는 [KO] 를 쓴다. */
data class PillStrings(
  val open: String,
  val justNow: String,
  val minutesFmt: String,
  val hoursFmt: String,
  val daysFmt: String,
  val agoFmt: String,
  val descFmt: String,
  val descStale: String,
  val descNoSource: String,
  val goneDecision: String,
  val goneReview: String,
  val goneRunning: String,
) {
  companion object {
    val KO = PillStrings(
      open = "열기",
      justNow = "방금",
      minutesFmt = "%d분",
      hoursFmt = "%d시간",
      daysFmt = "%d일",
      agoFmt = "%s 전",
      descFmt = "Paseo 상태: 결정 %1\$d, 리뷰 %2\$d, 진행 %3\$d. 두 번 탭하면 목록 열기",
      descStale = "연결 끊김",
      descNoSource = "Paseo가 실행 중이 아님",
      goneDecision = "처리됨",
      goneReview = "확인됨",
      goneRunning = "끝남",
    )
  }
}

/** 경과 표기: 1분 미만 방금, 60분 미만 N분, 24시간 미만 N시간, 그 이상 N일. ago 면 " 전"을 붙인다(방금 제외). */
fun ageLabel(sinceMs: Long, nowMs: Long, ago: Boolean, s: PillStrings): String {
  val minutes = ((nowMs - sinceMs).coerceAtLeast(0L) / 60_000L)
  val base = when {
    minutes < 1 -> return s.justNow
    minutes < 60 -> s.minutesFmt.format(minutes)
    minutes < 24 * 60 -> s.hoursFmt.format(minutes / 60)
    else -> s.daysFmt.format(minutes / (24 * 60))
  }
  return if (ago) s.agoFmt.format(base) else base
}

/**
 * 알약 모드 결정. STALE·NO_SOURCE 면 결정이 있어도 STALE.
 * staleMs: 마지막 LIVE 이후 경과(STALE 꼬리 표기용).
 */
fun pillModel(s: StatusSnapshot, f: Freshness, staleMs: Long, strings: PillStrings): PillModel {
  val c = s.counts
  val baseDesc = strings.descFmt.format(c.decision, c.review, c.running)
  val topDecision = s.items.firstOrNull { it.group == Group.DECISION }
  val topKey = topDecision?.let { "${it.serverId}|${it.agentId}" }
  return when {
    f == Freshness.NO_SOURCE -> PillModel(
      PillMode.STALE, c.decision, c.review, c.running, null, strings.open, topKey,
      "${strings.descNoSource}. $baseDesc",
    )
    f == Freshness.STALE -> PillModel(
      PillMode.STALE, c.decision, c.review, c.running, null,
      ageLabel(0, staleMs.coerceAtLeast(0), ago = false, s = strings).takeIf { staleMs >= 60_000 },
      topKey, "${strings.descStale}. $baseDesc",
    )
    c.decision > 0 -> {
      val headline = topDecision?.let { item ->
        val request = item.detail.substringBefore(':').trim()
        listOf(item.title.ifBlank { item.project }, request).filter { it.isNotBlank() }.joinToString(" · ")
      }
      PillModel(PillMode.DECISION, c.decision, c.review, c.running, headline, null, topKey, baseDesc)
    }
    c.review > 0 -> PillModel(PillMode.NORMAL, 0, c.review, c.running, null, null, null, baseDesc)
    else -> PillModel(PillMode.CLEAR, 0, 0, c.running, null, null, null, baseDesc)
  }
}
