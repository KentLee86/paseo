package sh.paseo.livestatus.push

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.paseo.livestatus.Fixtures
import sh.paseo.livestatus.PushConfig

class NtfyChannelTest {
  private val wall0 = 1_797_800_000_000L

  private class FakeClock(var el: Long = 1_000_000L, var wall: Long = 1_797_800_000_000L) : NtfyChannel.Clock {
    override fun elapsed() = el
    override fun wall() = wall
    fun advance(ms: Long) { el += ms; wall += ms }
  }

  private class FakeScheduler(private val clock: FakeClock) : NtfyChannel.Scheduler {
    val tasks = mutableListOf<Pair<Long, Runnable>>()
    override fun post(delayMs: Long, r: Runnable) { tasks += (clock.el + delayMs) to r }
    override fun cancel(r: Runnable) { tasks.removeAll { it.second === r } }
    /** 시계를 ms 만큼 진행하며 만기된 작업을 차례로 실행한다. */
    fun advance(ms: Long) {
      val end = clock.el + ms
      while (true) {
        val next = tasks.filter { it.first <= end }.minByOrNull { it.first } ?: break
        tasks.remove(next)
        clock.advance(next.first - clock.el)
        next.second.run()
      }
      clock.advance(end - clock.el)
    }
  }

  private class Opened(val url: String, val token: String?, val readTimeoutMs: Long, val sink: NtfyChannel.Sink) {
    var cancelled = false
  }

  private class FakeTransport : NtfyChannel.Transport {
    val opened = mutableListOf<Opened>()
    override fun open(url: String, token: String?, readTimeoutMs: Long, sink: NtfyChannel.Sink): NtfyChannel.Handle {
      val o = Opened(url, token, readTimeoutMs, sink)
      opened += o
      return NtfyChannel.Handle { o.cancelled = true }
    }
  }

  private class Rec : NtfyChannel.Listener, NtfyChannel.Cursor {
    val msgs = mutableListOf<Pair<NtfyEvent, Boolean>>()
    val states = mutableListOf<ChannelState>()
    var saved: Pair<String, Long>? = null
    override fun onHostSummary(e: NtfyEvent, replay: Boolean) { msgs += e to replay }
    override fun onHealth(h: ChannelHealth, reason: String) { states += h.state }
    override fun read(): Pair<String?, Long> = saved?.let { it.first to it.second } ?: (null to 0L)
    override fun write(id: String, wall: Long) { saved = id to wall }
  }

  private val clock = FakeClock()
  private val sched = FakeScheduler(clock)
  private val transport = FakeTransport()
  private val rec = Rec()
  private val cfg = PushConfig("http://10.0.2.2:18093/", "overlaypoc-ls-abc", "tk_secret", 45_000)
  private fun channel() = NtfyChannel(cfg, rec, rec, transport, sched, clock, jitter = { 0.5 })

  private fun keepalive() = """{"id":"k${clock.el}","time":${clock.wall / 1000},"event":"keepalive","topic":"overlaypoc-ls-abc"}"""
  private fun message(id: String, timeSec: Long) = JSONObject().put("id", id).put("time", timeSec).put("event", "message")
    .put("topic", "overlaypoc-ls-abc").put("message", Fixtures.json("push-host-basic")).toString()

  @Test fun opensJsonStreamWithSinceBearerAndReadTimeout() {
    val ch = channel()
    ch.start()
    val o = transport.opened.single()
    assertEquals("http://10.0.2.2:18093/overlaypoc-ls-abc/json?since=11m", o.url)
    assertEquals("tk_secret", o.token)
    assertEquals(3 * 45_000L + 30_000, o.readTimeoutMs)
    assertEquals(ChannelState.CONNECTING, ch.health().state)
    o.sink.onOpen()
    assertEquals(ChannelState.OPEN, ch.health().state)
    assertEquals(0L, ch.health().downSinceElapsed)
  }

  @Test fun keepaliveEventRefreshesLastFrame() {
    val ch = channel()
    ch.start()
    val sink = transport.opened.single().sink
    sink.onOpen()
    for (i in 1..3) {
      clock.advance(45_000)
      sink.onLine(keepalive())
    }
    val h = ch.health()
    assertEquals(clock.el, h.lastFrameElapsed)
    assertEquals(3L, h.frames)
    assertEquals(0L, h.messages)
    assertTrue(rec.msgs.isEmpty())
    assertFalse(WatchRule.channelDead(clock.el + 164_000, h, 45_000))
    assertTrue(WatchRule.channelDead(clock.el + 166_000, h, 45_000))
  }

  @Test fun readTimeoutAndStreamEndReconnectWithBackoff() {
    val ch = channel()
    ch.start()
    transport.opened[0].sink.onOpen()
    transport.opened[0].sink.onDown("read SocketTimeoutException")
    assertEquals(ChannelState.BACKOFF, ch.health().state)
    assertTrue(ch.health().downSinceElapsed > 0)
    sched.advance(4_999)
    assertEquals(1, transport.opened.size)
    sched.advance(1)
    assertEquals(2, transport.opened.size)
    transport.opened[1].sink.onOpen()
    assertEquals(1L, ch.health().reconnects)
    // 스트림 끝(EOF)도 같은 경로로 다시 붙는다
    transport.opened[1].sink.onDown("eof")
    assertEquals(ChannelState.BACKOFF, ch.health().state)
    sched.advance(5_000)
    assertEquals(3, transport.opened.size)
    // 늦게 온 옛 연결의 콜백은 버린다
    transport.opened[0].sink.onLine(keepalive())
    assertEquals(0L, ch.health().frames)
  }

  @Test fun messagesUpdateCursorAndMarkReplay() {
    val ch = channel()
    ch.start()
    val sink = transport.opened.single().sink
    sink.onOpen()
    sink.onLine(message("m1", clock.wall / 1000 - 60))
    clock.advance(2_000)
    sink.onLine(message("m2", clock.wall / 1000 + 1))
    assertEquals(listOf(true, false), rec.msgs.map { it.second })
    assertEquals(3L, rec.msgs[0].first.summary!!.seq)
    assertEquals("m2", ch.lastId())
    sink.onDown("eof")
    sched.advance(10_000)
    assertEquals("m2", rec.saved!!.first)
    assertTrue(transport.opened.last().url.endsWith("since=m2"))
  }

  @Test fun stopKeepsCursorOnlyForTheSameTopic() {
    assertTrue(channel().sameTarget(cfg.copy(token = null, keepaliveMs = 60_000)))
    assertFalse(channel().sameTarget(cfg.copy(topic = "overlaypoc-ls-other")))
    assertFalse(channel().sameTarget(null))

    val ch = channel()
    ch.start()
    val sink = transport.opened.single().sink
    sink.onOpen()
    sink.onLine(message("m1", clock.wall / 1000))
    assertEquals("m1", rec.saved!!.first)
    clock.advance(2_000)
    sink.onLine(message("m2", clock.wall / 1000))
    // push 를 끄면 설정 쪽이 커서를 지운다. 멈출 때 m2 를 다시 쓰면 다음 연결이 since=m2 로 재생을 건너뛴다.
    rec.saved = null
    ch.stop(keepCursor = false)
    sched.advance(20_000)
    assertEquals(null, rec.saved)
    channel().start()
    assertTrue(transport.opened.last().url.endsWith("since=11m"))

    // 같은 토픽으로 다시 붙을 때는 지금까지 받은 커서를 남긴다
    val again = channel()
    again.start()
    transport.opened.last().sink.onOpen()
    transport.opened.last().sink.onLine(message("m3", clock.wall / 1000))
    clock.advance(2_000)
    transport.opened.last().sink.onLine(message("m4", clock.wall / 1000))
    again.stop()
    assertEquals("m4", rec.saved!!.first)
  }

  @Test fun authFailureHoldsFifteenMinutesAndIgnoresReconnect() {
    for (code in listOf(401, 403)) {
      val before = transport.opened.size
      val ch = channel()
      ch.start()
      transport.opened.last().sink.onDown("http $code")
      assertEquals(ChannelState.AUTH, ch.health().state)
      assertTrue(ch.health().downSinceElapsed > 0)
      // 감시·망 변경·화면 켜짐의 즉시 재연결이 보류를 깨지 않는다
      ch.reconnectNow("watch")
      ch.reconnectNow("network")
      sched.advance(NtfyChannel.AUTH_HOLD_MS - 1)
      assertEquals(before + 1, transport.opened.size)
      sched.advance(1)
      assertEquals(before + 2, transport.opened.size)
      assertEquals(ChannelState.CONNECTING, ch.health().state)
      ch.stop()
    }
  }

  @Test fun rateLimitWaitsAtLeastOneMinute() {
    val ch = channel()
    ch.start()
    transport.opened.single().sink.onDown("http 429")
    assertEquals(ChannelState.BACKOFF, ch.health().state)
    sched.advance(NtfyChannel.RATE_LIMIT_MIN_MS - 1)
    assertEquals(1, transport.opened.size)
    sched.advance(1)
    assertEquals(2, transport.opened.size)
    // 다른 실패는 평소 백오프(첫 번째 5초 ± 지터)
    transport.opened.last().sink.onDown("http 500")
    sched.advance(10_000)
    assertEquals(3, transport.opened.size)
  }

  @Test fun reconnectNowCancelsOldStreamAndPauseWaits() {
    val ch = channel()
    ch.start()
    transport.opened[0].sink.onOpen()
    ch.reconnectNow("watch")
    assertTrue(transport.opened[0].cancelled)
    assertEquals(2, transport.opened.size)
    transport.opened[1].sink.onOpen()
    ch.pause(30_000)
    assertTrue(transport.opened[1].cancelled)
    assertEquals(ChannelState.PAUSED, ch.health().state)
    ch.reconnectNow("network")
    assertEquals(2, transport.opened.size)
    sched.advance(30_000)
    assertEquals(3, transport.opened.size)
    ch.stop()
    assertTrue(transport.opened[2].cancelled)
    assertEquals(ChannelState.OFF, ch.health().state)
  }
}
