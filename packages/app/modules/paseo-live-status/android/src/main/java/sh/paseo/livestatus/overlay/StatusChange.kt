package sh.paseo.livestatus.overlay

import sh.paseo.livestatus.Freshness
import sh.paseo.livestatus.Group
import sh.paseo.livestatus.StatusCounts
import sh.paseo.livestatus.StatusItem
import sh.paseo.livestatus.StatusSnapshot

/** 숨겨 둔 창을 잠깐 꺼내 보일 변화의 범위. 설정 `overlayReveal` 의 값이다. */
enum class RevealMode(val storageValue: String) {
  ALL("all"),
  /** 결정 필요·완료·오류만. */
  IMPORTANT("important"),
  OFF("off");

  companion object {
    fun of(value: String?): RevealMode? = entries.firstOrNull { it.storageValue == value }
  }
}

/** 채팅 하나의 변화. [gone] 이면 목록에서 빠진 것이고 [item] 은 빠지기 전 모습이다. */
data class StatusChange(val item: StatusItem, val gone: Boolean) {
  val important: Boolean get() = !gone && item.group != Group.RUNNING

  /** 작을수록 먼저 보여준다. */
  internal val rank: Int get() = when {
    gone -> 4
    item.group == Group.DECISION -> 0
    item.kind == "error" -> 1
    item.group == Group.REVIEW -> 2
    else -> 3
  }

  /** 알약에 넣는 한 줄. 폭이 모자라면 뒤가 잘리므로 무엇이 바뀌었는지를 앞에 둔다. */
  fun headline(s: PillStrings): String {
    val what = when {
      !gone -> item.detail.substringBefore(':').trim()
      item.group == Group.DECISION -> s.goneDecision
      item.group == Group.REVIEW -> s.goneReview
      else -> s.goneRunning
    }
    return listOf(what, item.title.ifBlank { item.project }).filter { it.isNotBlank() }.joinToString(" · ")
  }
}

/**
 * 스냅샷을 차례로 받아 직전과 달라진 채팅을 찾는다.
 *
 * 컴퓨터마다 마지막으로 연결돼 있을 때의 목록과 비교한다. 처음 연결된 컴퓨터의 목록은 기준일 뿐 변화가 아니다
 * (앱이 켜지며 컴퓨터가 하나씩 붙을 때마다 창이 나오지 않게 한다).
 *
 * 같은 상태라도 앱이 보낸 목록은 전체 30개, 푸시로 온 목록은 컴퓨터당 8개에서 잘리고 글 길이도 다르다.
 * 원천이 바뀔 때 생기는 그 차이는 변화로 세지 않는다.
 */
class ChangeDetector {
  private class Seen(val items: Map<String, StatusItem>, val counts: StatusCounts) {
    val cut: Boolean get() = items.size < counts.total
  }

  private val seen = HashMap<String, Seen>()

  /** 가장 먼저 알릴 변화 하나. 없으면 null. 끊긴 동안의 내용은 낡은 값이라 비교하지 않는다. */
  fun next(s: StatusSnapshot, f: Freshness, mode: RevealMode): StatusChange? {
    if (f != Freshness.LIVE) return null
    val changes = ArrayList<StatusChange>()
    for ((host, now) in onlineHosts(s)) {
      val old = seen.put(host, now) ?: continue
      val cut = old.cut || now.cut
      for ((id, item) in now.items) {
        // 건수가 늘지 않았는데 새로 보이면 잘려 있던 항목이 올라온 것이다.
        val surfaced = cut && id !in old.items && now.counts.of(item.group) <= old.counts.of(item.group)
        if (!surfaced && differs(old.items[id], item)) changes += StatusChange(item, gone = false)
      }
      if (!cut) for ((id, item) in old.items) if (id !in now.items) changes += StatusChange(item, gone = true)
    }
    return when (mode) {
      RevealMode.OFF -> null
      RevealMode.IMPORTANT -> changes.filter { it.important }.minByOrNull { it.rank }
      RevealMode.ALL -> changes.minByOrNull { it.rank }
    }
  }

  /** 실행 중 ↔ 백그라운드 대기처럼 알약에 드러나지 않는 차이는 세지 않는다. */
  private fun differs(old: StatusItem?, now: StatusItem): Boolean = when {
    old == null || old.group != now.group -> true
    now.group == Group.DECISION -> old.detail.take(DETAIL_SAME) != now.detail.take(DETAIL_SAME)
    now.group == Group.REVIEW -> old.kind != now.kind
    else -> false
  }

  /** 연결된 컴퓨터별 목록. 컴퓨터 목록이 없는 옛 스냅샷은 전체를 하나로 본다. */
  private fun onlineHosts(s: StatusSnapshot): Map<String, Seen> {
    val hosts = s.hostList ?: return mapOf("" to Seen(s.items.associateBy { "${it.serverId}|${it.agentId}" }, s.counts))
    val items = s.items.groupBy { it.serverId }
    return hosts.filter { it.online }
      .associate { h -> h.serverId to Seen(items[h.serverId].orEmpty().associateBy { it.agentId }, h.counts) }
  }

  private fun StatusCounts.of(group: String) = when (group) {
    Group.DECISION -> decision
    Group.REVIEW -> review
    else -> running
  }

  private companion object {
    /** 푸시는 설명을 60자에서 자른다(`PUSH_MAX_DETAIL`). 그보다 짧은 앞부분만 비교한다. */
    const val DETAIL_SAME = 50
  }
}
