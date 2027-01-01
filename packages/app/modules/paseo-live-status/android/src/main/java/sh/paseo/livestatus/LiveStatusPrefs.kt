package sh.paseo.livestatus

import android.content.Context
import android.content.SharedPreferences
import io.github.kentlee86.floatingoverlay.android.EdgeStashPrefs
import io.github.kentlee86.floatingoverlay.core.OverlayState
import io.github.kentlee86.floatingoverlay.core.StashStyle
import java.net.URI
import sh.paseo.livestatus.overlay.RevealMode
import sh.paseo.livestatus.push.WatchConfig

/** JS 의 `LiveStatusConfig` 와 같은 값. 부팅 수신기·JS 없이 재생성된 서비스도 읽는다. */
data class LiveStatusConfig(
  val enabled: Boolean,
  val overlay: Boolean,
  val showInApp: Boolean,
  val startOnBoot: Boolean,
  /** 플로팅 창 불투명도(%). */
  val overlayOpacity: Int = 100,
  /** 가장자리 숨김 모양("peek" | "handle"). */
  val overlayStashStyle: String = StashStyle.PEEK.storageValue,
  /** 숨긴 동안 내용이 바뀌면 잠깐 꺼내 보일 범위([RevealMode]). */
  val overlayReveal: String = RevealMode.ALL.storageValue,
  /** 잠깐 꺼내 보이는 시간(초). */
  val overlayRevealSeconds: Int = 5,
)

/**
 * ntfy 수신 설정(plan 4.6). 토큰은 Bearer 헤더로만 쓰고 로그·dump·JS 반환값에 넣지 않는다.
 * source 는 설정을 준 호스트(serverId), rev 는 그 설정의 지문이다(rollout 계획 2.3). 시험 주입은 둘 다 없다.
 */
data class PushConfig(
  val url: String,
  val topic: String,
  val token: String?,
  val keepaliveMs: Long,
  val source: String? = null,
  val rev: String? = null,
)

/**
 * 설정·잠금 화면 설정·알약 위치를 한 파일(`paseo_live_status`)에 둔다(통합 지침 8).
 * 스냅샷 원본(`snapshot.v1`)도 같은 파일이며 [StatusStore] 가 쓴다.
 */
internal object LiveStatusPrefs {
  const val FILE = "paseo_live_status"
  private val CONFIG_KEYS = setOf("enabled", "overlay", "showInApp", "startOnBoot")
  private val OPACITY = 20..100
  private val REVEAL_SECONDS = 1..60
  private val STASH_STYLES = setOf(StashStyle.PEEK.storageValue, StashStyle.HANDLE.storageValue)
  private val DEFAULTS = LiveStatusConfig(enabled = false, overlay = true, showInApp = false, startOnBoot = true)

  fun sp(ctx: Context): SharedPreferences = ctx.getSharedPreferences(FILE, Context.MODE_PRIVATE)

  fun read(ctx: Context): LiveStatusConfig = read(sp(ctx))

  fun read(sp: SharedPreferences): LiveStatusConfig {
    return LiveStatusConfig(
      enabled = sp.getBoolean("enabled", DEFAULTS.enabled),
      overlay = sp.getBoolean("overlay", DEFAULTS.overlay),
      showInApp = sp.getBoolean("showInApp", DEFAULTS.showInApp),
      startOnBoot = sp.getBoolean("startOnBoot", DEFAULTS.startOnBoot),
      overlayOpacity = sp.getInt("overlayOpacity", DEFAULTS.overlayOpacity).coerceIn(OPACITY),
      overlayStashStyle = sp.getString("overlayStashStyle", DEFAULTS.overlayStashStyle)
        ?.takeIf { it in STASH_STYLES } ?: DEFAULTS.overlayStashStyle,
      overlayReveal = RevealMode.of(sp.getString("overlayReveal", null))?.storageValue ?: DEFAULTS.overlayReveal,
      overlayRevealSeconds = sp.getInt("overlayRevealSeconds", DEFAULTS.overlayRevealSeconds).coerceIn(REVEAL_SECONDS),
    )
  }

  fun write(ctx: Context, patch: Map<String, Any?>) = write(sp(ctx), patch)

  /** 모르는 키·형이 다른 값은 무시한다. 숫자는 JS 에서 Double 로 온다. */
  fun write(sp: SharedPreferences, patch: Map<String, Any?>) {
    val e = sp.edit()
    for ((k, v) in patch) {
      if (k in CONFIG_KEYS && v is Boolean) e.putBoolean(k, v)
      if (k == "overlayOpacity" && v is Number && !v.toDouble().isNaN()) e.putInt(k, v.toInt().coerceIn(OPACITY))
      if (k == "overlayStashStyle" && v is String && v in STASH_STYLES) e.putString(k, v)
      if (k == "overlayReveal" && v is String && RevealMode.of(v) != null) e.putString(k, v)
      if (k == "overlayRevealSeconds" && v is Number && !v.toDouble().isNaN()) e.putInt(k, v.toInt().coerceIn(REVEAL_SECONDS))
    }
    e.commit()
  }

  fun lock(ctx: Context): LockPrefs = lock(sp(ctx), android.os.Build.VERSION.SDK_INT)

  fun lock(sp: SharedPreferences, sdk: Int = 35): LockPrefs {
    return LockPrefs(
      detailFull = sp.getString("lockDetail", "full") != "counts",
      promote = sp.getString("promote", "active")?.takeIf { it in LockPrefs.PROMOTE_VALUES } ?: "active",
      notificationStyle = LockPrefs.resolveStyle(sp.getString("notificationStyle", null), sdk),
    )
  }

  /** key: lockDetail(full|counts) | promote(active|decision|off) | notificationStyle(picker|live_update). 허용 밖이면 false. */
  fun setLock(ctx: Context, key: String, value: String): Boolean = setLock(sp(ctx), key, value)

  fun setLock(sp: SharedPreferences, key: String, value: String): Boolean {
    val ok = when (key) {
      "lockDetail" -> value == "full" || value == "counts"
      "promote" -> value in LockPrefs.PROMOTE_VALUES
      "notificationStyle" -> value in LockPrefs.NOTIFICATION_STYLE_VALUES
      else -> false
    }
    if (ok) sp.edit().putString(key, value).commit()
    return ok
  }

  fun readOverlayState(ctx: Context, bucket: String): OverlayState? = readOverlayState(sp(ctx), bucket)

  /** 알약 위치와 가장자리 숨김 상태. 가장자리에만 붙던 버전의 `edge` 값도 읽는다. */
  fun readOverlayState(sp: SharedPreferences, bucket: String): OverlayState? = EdgeStashPrefs.readState(
    prefs = sp,
    xKey = "pos.$bucket.x",
    yKey = "pos.$bucket.y",
    stashKey = "pos.$bucket.stash",
    legacyEdgeKey = "pos.$bucket.edge",
    defaultX = 1f,
    defaultY = 0.3f,
  )

  fun writeOverlayState(ctx: Context, bucket: String, state: OverlayState) = writeOverlayState(sp(ctx), bucket, state)

  fun writeOverlayState(sp: SharedPreferences, bucket: String, state: OverlayState) {
    EdgeStashPrefs.writeState(
      prefs = sp,
      xKey = "pos.$bucket.x",
      yKey = "pos.$bucket.y",
      stashKey = "pos.$bucket.stash",
      state = state,
      legacyEdgeKey = "pos.$bucket.edge",
    )
  }

  fun readPos(ctx: Context, bucket: String): Pair<Float, Float>? = readPos(sp(ctx), bucket)

  fun readPos(sp: SharedPreferences, bucket: String): Pair<Float, Float>? =
    readOverlayState(sp, bucket)?.let { it.xFrac to it.yFrac }

  fun writePos(ctx: Context, bucket: String, xFrac: Float, yFrac: Float) = writePos(sp(ctx), bucket, xFrac, yFrac)

  fun writePos(sp: SharedPreferences, bucket: String, xFrac: Float, yFrac: Float) {
    writeOverlayState(sp, bucket, OverlayState(xFrac, yFrac, stashedEdge = null))
  }

  // ---------- push(2단계). 운영 빌드는 JS 의 setPushConfig(플러그인 RPC 응답)로만 켠다 ----------
  private val TOPIC_RE = Regex("[A-Za-z0-9_-]{1,64}")
  const val DEFAULT_KEEPALIVE_MS = 45_000L

  fun readPush(ctx: Context): PushConfig? = readPush(sp(ctx))

  fun readPush(sp: SharedPreferences): PushConfig? {
    val url = sp.getString("push.url", null)?.takeIf { it.isNotEmpty() } ?: return null
    val topic = sp.getString("push.topic", null)?.takeIf { it.isNotEmpty() } ?: return null
    return PushConfig(url, topic, sp.getString("push.token", null)?.takeIf { it.isNotEmpty() },
      sp.getLong("push.keepaliveMs", DEFAULT_KEEPALIVE_MS).takeIf { it > 0 } ?: DEFAULT_KEEPALIVE_MS,
      sp.getString("push.source", null)?.takeIf { it.isNotEmpty() }, sp.getString("push.rev", null)?.takeIf { it.isNotEmpty() })
  }

  fun writePush(
    ctx: Context, url: String, topic: String?, token: String?, keepaliveMs: Long, source: String? = null, rev: String? = null,
  ): String? = writePush(sp(ctx), url, topic, token, keepaliveMs, source, rev)

  /**
   * 검증에 실패하면 그 이유, 저장했으면 null. url 이 비면 push 를 끈다(커서·host 상태·출처도 지운다).
   * source·rev 가 없으면(시험 주입) 저장된 출처도 지운다.
   */
  fun writePush(
    sp: SharedPreferences, url: String, topic: String?, token: String?, keepaliveMs: Long, source: String? = null, rev: String? = null,
  ): String? {
    val e = sp.edit()
    if (url.isEmpty()) {
      e.remove("push.url").remove("push.topic").remove("push.token").remove("push.keepaliveMs")
        .remove("push.source").remove("push.rev")
        .remove("push.lastId").remove("push.lastMsgWall").remove("push.hosts.v1").commit()
      return null
    }
    val u = runCatching { URI(url) }.getOrNull() ?: return "url"
    if (u.scheme !in setOf("http", "https") || u.host.isNullOrEmpty() || u.rawUserInfo != null || u.rawQuery != null) return "url"
    if (topic == null || !TOPIC_RE.matches(topic)) return "topic"
    // 커서·host 상태는 토픽마다 다르다. 다른 토픽으로 바꾸면 처음 연결처럼 `since=11m` 부터 받는다.
    if (sp.getString("push.url", null) != url.trimEnd('/') || sp.getString("push.topic", null) != topic)
      e.remove("push.lastId").remove("push.lastMsgWall").remove("push.hosts.v1")
    e.putString("push.url", url.trimEnd('/')).putString("push.topic", topic)
    if (token.isNullOrEmpty()) e.remove("push.token") else e.putString("push.token", token)
    if (keepaliveMs > 0) e.putLong("push.keepaliveMs", keepaliveMs) else e.remove("push.keepaliveMs")
    if (source.isNullOrEmpty()) e.remove("push.source") else e.putString("push.source", source)
    if (rev.isNullOrEmpty()) e.remove("push.rev") else e.putString("push.rev", rev)
    e.commit()
    return null
  }

  /**
   * JS `setPushConfig` 입력(rollout 계획 2.3)의 형식 검사. 숫자는 JS 에서 Double 로 온다.
   * 반환: (설정, null) 또는 (null, 오류 코드). url·topic 의 내용 검사는 [writePush] 가 한다.
   */
  fun parsePushInput(m: Map<String, Any?>): Pair<PushConfig?, String?> {
    val url = (m["url"] as? String)?.takeIf { it.isNotEmpty() } ?: return null to "url"
    val topic = m["topic"] as? String ?: return null to "topic"
    val token = m["token"].let { if (it == null) null else it as? String ?: return null to "token" }
    val keepalive = (m["keepaliveMs"] as? Number)?.toDouble()
    if (keepalive == null || keepalive.isNaN() || keepalive < 1_000 || keepalive > 3_600_000) return null to "keepaliveMs"
    val source = (m["source"] as? String)?.takeIf { it.isNotEmpty() && it.length <= 128 } ?: return null to "source"
    val rev = (m["rev"] as? String)?.takeIf { it.isNotEmpty() && it.length <= 64 } ?: return null to "rev"
    return PushConfig(url, topic, token, keepalive.toLong(), source, rev) to null
  }

  fun readCursor(ctx: Context): Pair<String?, Long> =
    sp(ctx).let { it.getString("push.lastId", null) to it.getLong("push.lastMsgWall", 0L) }

  fun writeCursor(ctx: Context, id: String, wall: Long) {
    sp(ctx).edit().putString("push.lastId", id).putLong("push.lastMsgWall", wall).apply()
  }

  /** 시험 덮어쓰기 `test.*`(0 = 기본). keepalive 는 push 설정의 값. */
  fun readWatch(ctx: Context): WatchConfig {
    val sp = sp(ctx)
    val d = WatchConfig()
    fun v(k: String, def: Long) = sp.getLong(k, 0L).takeIf { it > 0 } ?: def
    return WatchConfig(
      triggerMs = v("test.watchTriggerMs", d.triggerMs),
      hostStaleMs = v("test.hostStaleMs", d.hostStaleMs),
      channelStaleMs = v("test.channelStaleMs", d.channelStaleMs),
      fallbackGapMs = v("test.fallbackGapMs", d.fallbackGapMs),
      keepaliveMs = readPush(ctx)?.keepaliveMs ?: d.keepaliveMs,
    )
  }

  fun writeWatch(ctx: Context, values: Map<String, Long>) {
    val e = sp(ctx).edit()
    for ((k, v) in values) {
      val key = "test.$k"
      if (v > 0) e.putLong(key, v) else e.remove(key)
    }
    e.commit()
  }
}
