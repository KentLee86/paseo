package sh.paseo.livestatus.push

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.paseo.livestatus.Fixtures
import sh.paseo.livestatus.Freshness
import sh.paseo.livestatus.Group
import sh.paseo.livestatus.HostEntry
import sh.paseo.livestatus.HostsSummary
import sh.paseo.livestatus.StatusCounts
import sh.paseo.livestatus.StatusItem
import sh.paseo.livestatus.StatusSnapshot

class PushMergeTest {
  private val min = 60_000L
  private val wall0 = 1_797_800_000_000L
  private val el0 = 10_000_000L
  private val basic = requireNotNull(HostSummary.parse(Fixtures.json("push-host-basic")))
  private val open = ChannelHealth(state = ChannelState.OPEN, openSinceElapsed = el0 - min, lastFrameElapsed = el0)

  private fun summary(sid: String = "srv_test1", boot: String = "b1", seq: Long = 3, at: Long = wall0, off: Boolean = false,
    counts: StatusCounts = basic.counts, items: List<StatusItem> = basic.items.map { it.copy(serverId = sid) }) =
    basic.copy(sid = sid, boot = boot, seq = seq, at = at, off = off, counts = counts, items = items)

  private fun pushState(s: HostSummary, receivedElapsed: Long = el0, nowWall: Long = wall0) =
    PushMerge.state(s, "id-${s.seq}", receivedElapsed, nowWall, PushMerge.HOST_STALE_MS)

  private fun item(sid: String, agent: String, group: String, since: Long, host: String = "js-$sid") =
    StatusItem(sid, agent, group, "running", "t-$agent", "p", "d", host, since)

  private fun jsSnap(hosts: List<HostEntry>, items: List<StatusItem>, updatedAt: Long = wall0) = StatusSnapshot(
    1, updatedAt, HostsSummary(hosts.size, hosts.count { it.online }),
    StatusCounts(hosts.sumOf { it.counts.decision }, hosts.sumOf { it.counts.review }, hosts.sumOf { it.counts.running }),
    items, hosts,
  )

  // K-M1: 3.5 표 6행
  @Test fun acceptPushDecisions() {
    val prev = pushState(summary(seq = 3))
    assertEquals(PushMerge.Decision.PARSE, PushMerge.decide(prev, null, null))
    assertEquals(PushMerge.Decision.UNKNOWN_HOST, PushMerge.decide(null, summary(sid = "srv_gone"), setOf("srv_test1")))
    assertEquals(PushMerge.Decision.ACCEPT, PushMerge.decide(null, summary(sid = "srv_new"), emptySet()))
    assertEquals(PushMerge.Decision.ACCEPT, PushMerge.decide(null, summary(sid = "srv_new"), null))
    assertEquals(PushMerge.Decision.DUP, PushMerge.decide(prev, summary(seq = 3), null))
    assertEquals(PushMerge.Decision.OLD, PushMerge.decide(prev, summary(seq = 2), null))
    assertEquals(PushMerge.Decision.OLD, PushMerge.decide(prev, summary(boot = "b0", seq = 99, at = wall0 - 1), null))
    assertEquals(PushMerge.Decision.ACCEPT, PushMerge.decide(prev, summary(seq = 4), null))
    assertEquals(PushMerge.Decision.ACCEPT, PushMerge.decide(prev, summary(boot = "b2", seq = 1, at = wall0 + 1), null))
  }

  // K-M2
  @Test fun aliveUntilShrinksWithMessageAge() {
    val s = PushMerge.HOST_STALE_MS
    assertEquals(el0 + min, PushMerge.aliveUntil(el0, wall0 + 24 * min, wall0, false, s))
    assertEquals(el0, PushMerge.aliveUntil(el0, wall0 + 26 * min, wall0, false, s))
    assertEquals(el0 + 25 * min, PushMerge.aliveUntil(el0, wall0, wall0 + 5 * min, false, s))
    assertEquals(el0, PushMerge.aliveUntil(el0, wall0, wall0, true, s))
  }

  private fun input(js: JsView?, push: Map<String, PushHostState>, now: Long = el0, channel: ChannelHealth = open, wake: Long = 0) =
    MergeInput(now, wall0 + (now - el0), wake, js, push, channel)

  private val hostA = HostEntry("srv_test1", "gtr9", true, StatusCounts(0, 0, 1))

  // K-M3
  @Test fun sourceSelection() {
    val js = jsSnap(listOf(hostA), listOf(item("srv_test1", "a1", Group.RUNNING, wall0)))
    val p = mapOf("srv_test1" to pushState(summary(at = wall0 + 10_000)))
    // jsLive → JS
    assertEquals(Source.JS, PushMerge.merge(input(JsView(js, el0, wall0), p)).hosts[0].source)
    // !jsLive, push.at >= jsWall − 60s → PUSH
    val later = el0 + 200_000
    val pLater = mapOf("srv_test1" to pushState(summary(at = wall0 - 30_000), receivedElapsed = later, nowWall = wall0 + 200_000))
    assertEquals(Source.PUSH, PushMerge.merge(input(JsView(js, el0, wall0), pLater, now = later)).hosts[0].source)
    // push.at < jsWall − 60s → JS
    val pOld = mapOf("srv_test1" to pushState(summary(at = wall0 - 61_000), receivedElapsed = later, nowWall = wall0 + 200_000))
    assertEquals(Source.JS, PushMerge.merge(input(JsView(js, el0, wall0), pOld, now = later)).hosts[0].source)
    // JS 없음 → PUSH
    val r = PushMerge.merge(input(null, p))
    assertEquals(Source.PUSH, r.hosts[0].source)
    assertEquals(basic.counts, r.snapshot.counts)
    // push 없음 → JS
    assertEquals(Source.JS, PushMerge.merge(input(JsView(js, el0, wall0), emptyMap(), now = later)).hosts[0].source)
  }

  // K-M4
  @Test fun composesTwoHosts() {
    val hostB = HostEntry("srv_b", "nel", false, StatusCounts(0, 1, 0))
    val js = jsSnap(
      listOf(hostA, hostB),
      listOf(item("srv_test1", "a1", Group.RUNNING, wall0 - 1000), item("srv_b", "b1", Group.REVIEW, wall0 - 5000, host = "nel")),
    )
    val pushB = summary(sid = "srv_b", at = wall0 + 1000, counts = StatusCounts(1, 0, 0),
      items = listOf(item("srv_b", "b2", Group.DECISION, wall0 - 9000, host = "pubhost")))
    val stray = summary(sid = "srv_stray", at = wall0 + 1000)
    val r = PushMerge.merge(input(JsView(js, el0, wall0), mapOf("srv_b" to pushState(pushB), "srv_stray" to pushState(stray))))
    assertEquals(listOf("srv_test1", "srv_b"), r.hosts.map { it.serverId })
    assertEquals(listOf(Source.JS, Source.PUSH), r.hosts.map { it.source })
    assertEquals(StatusCounts(1, 0, 1), r.snapshot.counts)
    assertEquals(listOf("b2", "a1"), r.snapshot.items.map { it.agentId })
    assertEquals("nel", r.snapshot.items[0].host)
    assertEquals(listOf("gtr9", "nel"), r.snapshot.hostList!!.map { it.label })
    assertEquals(HostsSummary(2, 2), r.snapshot.hosts)

    // 30개 상한·since 내림차순
    val many = (1..40).map { item("srv_test1", "x$it", Group.RUNNING, wall0 - it * 1000L) }
    val big = PushMerge.merge(input(JsView(jsSnap(listOf(hostA.copy(counts = StatusCounts(0, 0, 40))), many), el0, wall0), emptyMap()))
    assertEquals(30, big.snapshot.items.size)
    assertEquals("x1", big.snapshot.items[0].agentId)
    assertEquals(40, big.snapshot.counts.running)
  }

  // K-M5
  @Test fun overallFreshness() {
    val hostB = HostEntry("srv_b", "nel", true, StatusCounts(0, 0, 0))
    val js = jsSnap(listOf(hostA, hostB), listOf(item("srv_test1", "a1", Group.RUNNING, wall0)))
    val later = el0 + 200_000 // JS live 끝
    val pB = mapOf("srv_b" to pushState(summary(sid = "srv_b", at = wall0 + 150_000, counts = StatusCounts(0, 0, 0), items = emptyList()),
      receivedElapsed = later, nowWall = wall0 + 200_000))
    // 건수 있는 A 가 STALE → STALE, 기준 시각은 A 의 마지막 live
    val r1 = PushMerge.merge(input(JsView(js, el0, wall0), pB, now = later))
    assertEquals(Freshness.STALE, r1.freshness)
    assertEquals(wall0, r1.lastLiveWall)
    // 건수 0 인 host 만 STALE, 다른 host LIVE → LIVE
    val js2 = jsSnap(listOf(hostA.copy(counts = StatusCounts(0, 0, 0)), hostB.copy(counts = StatusCounts(0, 0, 1))),
      listOf(item("srv_b", "b1", Group.RUNNING, wall0)))
    val pB2 = mapOf("srv_b" to pushState(summary(sid = "srv_b", at = wall0 + 150_000, counts = StatusCounts(0, 0, 1),
      items = listOf(item("srv_b", "b1", Group.RUNNING, wall0))), receivedElapsed = later, nowWall = wall0 + 200_000))
    val r2 = PushMerge.merge(input(JsView(js2, el0, wall0), pB2, now = later))
    assertEquals(listOf(Freshness.STALE, Freshness.LIVE), r2.hosts.map { it.fresh })
    assertEquals(Freshness.LIVE, r2.freshness)
    // 전부 STALE
    assertEquals(Freshness.STALE, PushMerge.merge(input(JsView(js2, el0, wall0), emptyMap(), now = later)).freshness)
    // JS 수신 없음(저장본) + push live 없음 → NO_SOURCE
    assertEquals(Freshness.NO_SOURCE, PushMerge.merge(input(JsView(js, 0, wall0), emptyMap())).freshness)
    assertEquals(Freshness.NO_SOURCE, PushMerge.merge(input(null, emptyMap())).freshness)
    // 깨움 유예 중이면 REFRESHING
    assertEquals(Freshness.REFRESHING, PushMerge.merge(input(JsView(js, el0, wall0), emptyMap(), now = later, wake = later - 1000)).freshness)
  }

  // K-M6
  @Test fun channelDownTurnsPushStaleAfterFiveMinutes() {
    val p = mapOf("srv_test1" to pushState(summary()))
    val down = el0
    fun at(ms: Long) = PushMerge.merge(input(null, p, now = el0 + ms,
      channel = ChannelHealth(state = ChannelState.BACKOFF, downSinceElapsed = down, lastFrameElapsed = el0))).hosts[0].fresh
    assertEquals(Freshness.LIVE, at(4 * min + 59_000))
    assertEquals(Freshness.STALE, at(5 * min + 1_000))
  }

  // K-M7
  @Test fun offTurnsHostStaleImmediately() {
    val off = summary(seq = 5, off = true)
    val r = PushMerge.merge(input(null, mapOf("srv_test1" to pushState(off))))
    assertEquals(Freshness.STALE, r.hosts[0].fresh)
    assertEquals(basic.counts, r.snapshot.counts)
    assertEquals(0L, r.hosts[0].lastLiveWall)
  }

  // K-M8
  @Test fun nextTransitionIsEarliestDeadline() {
    val js = jsSnap(listOf(hostA), emptyList())
    val p = mapOf("srv_test1" to pushState(summary(at = wall0 - 24 * min), receivedElapsed = el0, nowWall = wall0))
    val ch = ChannelHealth(state = ChannelState.BACKOFF, downSinceElapsed = el0 - 4 * min)
    // 마감: JS el0+150000, push el0+60000, 채널 el0+60000, 깨움 el0+4000
    assertEquals(el0 + 4_001, PushMerge.merge(input(JsView(js, el0, wall0), p, channel = ch, wake = el0)).nextTransitionAt)
    assertEquals(el0 + 60_001, PushMerge.merge(input(JsView(js, el0, wall0), p, channel = ch)).nextTransitionAt)
    assertEquals(el0 + 150_001, PushMerge.merge(input(JsView(js, el0, wall0), emptyMap())).nextTransitionAt)
    assertNull(PushMerge.merge(input(JsView(js, 0, wall0), emptyMap())).nextTransitionAt)
  }

  // K-M10
  @Test fun sinceParam() {
    assertEquals("m42", PushMerge.sinceParam("m42", wall0 - 5 * min, wall0))
    assertEquals("11m", PushMerge.sinceParam("m42", wall0 - 12 * min, wall0))
    assertEquals("11m", PushMerge.sinceParam(null, wall0, wall0))
    assertEquals("11m", PushMerge.sinceParam("", wall0, wall0))
    assertEquals("11m", PushMerge.sinceParam("m42", wall0 + min, wall0))
  }

  // 옛 JS(hostList 없음): 항목으로 host 를 근사하고 JS 가 모르는 push sid 는 뒤에 붙인다
  @Test fun legacySnapshotWithoutHostList() {
    val js = StatusSnapshot(1, wall0, HostsSummary(1, 1), StatusCounts(0, 1, 1),
      listOf(item("srv_a", "a1", Group.REVIEW, wall0), item("srv_a", "a2", Group.RUNNING, wall0)))
    val r = PushMerge.merge(input(JsView(js, el0, wall0), mapOf("srv_test1" to pushState(summary()))))
    assertEquals(listOf("srv_a", "srv_test1"), r.hosts.map { it.serverId })
    assertEquals(StatusCounts(0, 1, 1), r.hosts[0].counts)
    assertEquals(StatusCounts(1, 3, 2), r.snapshot.counts)
  }

  // K-W1
  @Test fun channelDeadAfterThreeKeepalivesPlus30s() {
    val h = ChannelHealth(state = ChannelState.OPEN, lastFrameElapsed = el0)
    assertFalse(WatchRule.channelDead(el0 + 164_000, h, 45_000))
    assertTrue(WatchRule.channelDead(el0 + 166_000, h, 45_000))
    assertFalse(WatchRule.channelDead(el0 + 999_000, h.copy(state = ChannelState.BACKOFF), 45_000))
  }

  // K-W2
  @Test fun fallbackDueRules() {
    val gap = 15 * min
    val stale = listOf("srv_test1")
    fun due(sinceLast: Long, fails: Int, interactive: Boolean = false, js: Boolean = true, running: Boolean = false,
      hosts: List<String> = stale) = WatchRule.fallbackDue(el0 + sinceLast, interactive, js, running, hosts, el0, fails, gap)
    assertFalse(due(60 * min, 0, interactive = true))
    assertFalse(due(60 * min, 0, js = false))
    assertFalse(due(60 * min, 0, running = true))
    assertFalse(due(60 * min, 0, hosts = emptyList()))
    assertTrue(WatchRule.fallbackDue(el0, false, true, false, stale, 0L, 0, gap))
    assertFalse(due(14 * min - 1, 0)); assertTrue(due(14 * min, 0))
    assertFalse(due(29 * min - 1, 1)); assertTrue(due(29 * min, 1))
    assertFalse(due(59 * min - 1, 3)); assertTrue(due(59 * min, 3))
  }

  // K-S1
  @Test fun snapshotHostListParseAndRoundTrip() {
    val o = JSONObject(Fixtures.json("normal"))
    assertNull(StatusSnapshot.parse(o.toString())!!.hostList)
    o.put("hostList", JSONArray()
      .put(JSONObject().put("serverId", "srv-gtr9").put("label", "gtr9-very-long-host-label").put("online", true)
        .put("counts", JSONObject().put("decision", 1).put("review", -2).put("running", 3)))
      .put(JSONObject().put("label", "no id"))
      .put("junk")
      .put(JSONObject().put("serverId", "srv-nel").put("label", "nel").put("online", false)))
    val s = StatusSnapshot.parse(o.toString())!!
    val hl = s.hostList!!
    assertEquals(listOf("srv-gtr9", "srv-nel"), hl.map { it.serverId })
    assertEquals(StatusCounts(1, 0, 3), hl[0].counts)
    assertEquals(16, hl[0].label.codePointCount(0, hl[0].label.length))
    assertFalse(hl[1].online)
    assertEquals(StatusCounts(0, 0, 0), hl[1].counts)
    assertEquals(s, StatusSnapshot.parse(s.toJson()))
    assertFalse(JSONObject(Fixtures.snapshot("normal").toJson()).has("hostList"))
  }
}
