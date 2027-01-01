package sh.paseo.livestatus.push

/** 화면 꺼짐 감시 규칙(plan 4.5). 순수 JVM. 시각은 elapsedRealtime. */
data class WatchConfig(
  val triggerMs: Long = 600_000,
  val hostStaleMs: Long = PushMerge.HOST_STALE_MS,
  val channelStaleMs: Long = PushMerge.CHANNEL_STALE_MS,
  val fallbackGapMs: Long = 900_000,
  val keepaliveMs: Long = 45_000,
)

object WatchRule {
  /** keepalive 를 세 번 놓치고 30초가 더 지났으면 OPEN 이라도 죽은 연결로 본다. */
  fun channelDead(now: Long, h: ChannelHealth, keepaliveMs: Long): Boolean =
    h.state == ChannelState.OPEN && h.lastFrameElapsed > 0 && now - h.lastFrameElapsed > deadAfter(keepaliveMs)

  fun deadAfter(keepaliveMs: Long) = 3 * keepaliveMs + 30_000

  /**
   * 화면이 꺼져 있고 JS 가 살아 있고 폴백이 돌고 있지 않은데 STALE host 가 있으면 폴백한다.
   * 실패가 이어지면 간격을 2배·4배로 늘린다. 비정확 알람이 조금 일찍 울려도 넘어가게 1분 여유를 둔다.
   */
  fun fallbackDue(
    now: Long,
    interactive: Boolean,
    jsAvailable: Boolean,
    running: Boolean,
    staleHosts: List<String>,
    lastFallbackAt: Long,
    fails: Int,
    gapMs: Long,
  ): Boolean =
    !interactive && jsAvailable && !running && staleHosts.isNotEmpty() &&
      (lastFallbackAt == 0L || now - lastFallbackAt >= gapMs * (1L shl minOf(fails, 2)) - 60_000)
}
