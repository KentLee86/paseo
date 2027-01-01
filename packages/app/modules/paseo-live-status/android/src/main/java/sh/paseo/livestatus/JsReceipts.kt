package sh.paseo.livestatus

/**
 * JS 스냅샷(`setSnapshot`) 수신 진단. dump 의 `ls.js.*` 줄이 된다.
 * 화면이 켜진 동안 JS 생산자는 60초마다 강제로 보내므로, JS 가 돌고 있으면 `updates` 가 늘고 `ageMs` 가 60초 안쪽이다.
 * `hosts` 는 마지막으로 받은 스냅샷이 말한 online/total 이다. Android 의존 없음(JVM 테스트 대상).
 */
internal class JsReceipts {
  private var updates = 0
  private var rejected = 0
  private var lastAt = 0L
  private var hosts: HostsSummary? = null

  /** `setSnapshot` 한 번. parse 에 실패했으면 `s == null` 이고 마지막 hosts 는 그대로 둔다. */
  @Synchronized
  fun record(nowElapsed: Long, s: StatusSnapshot?) {
    updates++
    lastAt = nowElapsed
    if (s == null) rejected++ else hosts = s.hosts
  }

  @Synchronized
  fun dumpLines(nowElapsed: Long): List<String> = listOf(
    "ls.js.updates=$updates",
    "ls.js.rejected=$rejected",
    "ls.js.ageMs=${if (lastAt > 0) nowElapsed - lastAt else -1}",
    "ls.js.hosts=${hosts?.let { "${it.online}/${it.total}" } ?: "-"}",
  )
}
