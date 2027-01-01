package sh.paseo.livestatus

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.util.Base64
import android.util.Log
import androidx.core.content.ContextCompat

/**
 * 시험 주입 수신기(action `sh.paseo.livestatus.DEBUG`). FLAG_DEBUGGABLE 이거나
 * `-PpaseoLiveStatusTestInject=true` 로 빌드했을 때만 런타임 등록한다(앱 프로세스가 떠 있어야 받는다).
 *
 * extras:
 *  - `b64=<base64 StatusSnapshot JSON>` [`ageMs=<long>`] [`hold=<bool, 기본 true>`]
 *  - `cmd=enable` 설정 enabled·overlay 를 켜고 서비스 시작 / `cmd=disable` 끄고 중지
 *  - `cmd=config` 와 `--ez enabled|overlay|showInApp|startOnBoot`, `--ei overlayOpacity <20~100>`, `--es overlayStashStyle peek|handle`,
 *    `--es overlayReveal all|important|off`, `--ei overlayRevealSeconds <1~60>` 일부 저장 후 적용
 *  - `cmd=release` hold 해제 / `cmd=forget` 원천 없음(NO_SOURCE)으로
 *  - `cmd=ignoreKeyguard --ez value <bool>` 알약의 잠금 화면 숨김 조건 끄기(판별용)
 *  - `cmd=status` 결과 문자열로 상태 요약 / `cmd=lockDump` 잠금 화면 진단
 *  - `cmd=lockPref --es key lockDetail|promote|notificationStyle --es value …` / `cmd=pinWidget`
 *  - `cmd=pushConfig --es url <u> --es topic <t> [--es token <tk>] [--el keepaliveMs <n>]`(url 빈 문자열이면 해제)
 *  - `cmd=pushStatus` / `cmd=pushPause --el ms <n>`
 *  - `cmd=watchConfig --el triggerMs|hostStaleMs|channelStaleMs|fallbackGapMs <n>`(0 = 기본) / `cmd=watchNow` / `cmd=fallbackNow`
 * 결과는 ordered broadcast 결과 문자열(`am broadcast` 출력의 data=)과 logcat 에 남긴다.
 */
internal object DebugInject {
  const val ACTION = "sh.paseo.livestatus.DEBUG"
  private const val TAG = "PaseoLiveStatus"
  @Volatile private var registered = false
  @Volatile var ignoreKeyguard = false
    private set

  fun allowed(ctx: Context) = BuildConfig.TEST_INJECT || (ctx.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

  fun ensureRegistered(appCtx: Context) {
    if (registered || !allowed(appCtx)) return
    synchronized(this) {
      if (registered) return
      ContextCompat.registerReceiver(appCtx.applicationContext, Receiver(), IntentFilter(ACTION), ContextCompat.RECEIVER_EXPORTED)
      registered = true
      Log.i(TAG, "debug inject registered")
    }
  }

  private class Receiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
      val app = ctx.applicationContext
      val result = runCatching { handle(app, intent) }.getOrElse { "error ${it.javaClass.simpleName}: ${it.message}" }
      Log.i(TAG, "debug ${intent.getStringExtra("cmd") ?: "b64"} -> $result")
      if (isOrderedBroadcast) resultData = result
    }
  }

  private fun handle(ctx: Context, intent: Intent): String {
    intent.getStringExtra("b64")?.let { b64 ->
      val json = String(Base64.decode(b64, Base64.DEFAULT), Charsets.UTF_8)
      val ok = StatusStore.debugSet(ctx, json, intent.getLongExtra("ageMs", 0L), intent.getBooleanExtra("hold", true))
      val s = StatusStore.current(ctx)
      return "inject ok=$ok counts=${s.counts.decision}/${s.counts.review}/${s.counts.running} items=${s.items.size} fresh=${StatusStore.freshness(ctx)}"
    }
    return when (val cmd = intent.getStringExtra("cmd")) {
      "enable" -> { LiveStatusController.applyConfig(ctx, mapOf("enabled" to true, "overlay" to true)); "enabled" }
      "disable" -> { LiveStatusController.applyConfig(ctx, mapOf("enabled" to false)); "disabled" }
      "config" -> {
        val patch = listOf("enabled", "overlay", "showInApp", "startOnBoot")
          .filter { intent.hasExtra(it) }.associateWith { intent.getBooleanExtra(it, false) as Any? }.toMutableMap()
        val opacity = intent.getIntExtra("overlayOpacity", -1)
        if (opacity >= 0) patch["overlayOpacity"] = opacity
        intent.getStringExtra("overlayStashStyle")?.let { patch["overlayStashStyle"] = it }
        intent.getStringExtra("overlayReveal")?.let { patch["overlayReveal"] = it }
        val revealSeconds = intent.getIntExtra("overlayRevealSeconds", -1)
        if (revealSeconds >= 0) patch["overlayRevealSeconds"] = revealSeconds
        LiveStatusController.applyConfig(ctx, patch)
        LiveStatusPrefs.read(ctx).toString()
      }
      "release" -> { StatusStore.debugRelease(ctx); "released" }
      "forget" -> { StatusStore.debugForget(ctx); "fresh=${StatusStore.freshness(ctx)}" }
      "ignoreKeyguard" -> {
        ignoreKeyguard = intent.getBooleanExtra("value", true)
        LiveStatusService.instance?.sync("debug_keyguard")
        "ignoreKeyguard=$ignoreKeyguard"
      }
      "status" -> {
        val s = StatusStore.current(ctx)
        "${LiveStatusController.status(ctx)} fresh=${StatusStore.freshness(ctx)} " +
          "counts=${s.counts.decision}/${s.counts.review}/${s.counts.running} hold=${StatusStore.holding}"
      }
      "lockDump" -> LockBridge.state(ctx).toString()
      "lockPref" -> {
        val key = intent.getStringExtra("key") ?: return "missing key"
        val value = intent.getStringExtra("value") ?: return "missing value"
        val ok = LockBridge.setPref(ctx, key, value)
        val st = LiveStatusPrefs.lock(ctx)
        "lockPref ok=$ok style=${st.notificationStyle} detail=${if (st.detailFull) "full" else "counts"} promote=${st.promote}"
      }
      "pinWidget" -> "pin=${LockBridge.requestPinWidget(ctx)}"
      "pushConfig" -> {
        val url = intent.getStringExtra("url") ?: return "invalid url"
        val err = LiveStatusPrefs.writePush(ctx, url, intent.getStringExtra("topic"), intent.getStringExtra("token"),
          intent.getLongExtra("keepaliveMs", 0L))
        if (err != null) return "invalid $err"
        LiveStatusService.instance?.applyPushConfig("debug")
        LiveStatusPrefs.readPush(ctx)?.let { "push=on url=${it.url} topic=${it.topic} keepaliveMs=${it.keepaliveMs}" } ?: "push=off"
      }
      "pushStatus" -> LiveStatusService.instance?.pushStatus() ?: "service=off"
      "watchConfig" -> {
        val keys = mapOf("triggerMs" to "watchTriggerMs", "hostStaleMs" to "hostStaleMs",
          "channelStaleMs" to "channelStaleMs", "fallbackGapMs" to "fallbackGapMs")
        LiveStatusPrefs.writeWatch(ctx, keys.filterKeys { intent.hasExtra(it) }.entries.associate { (k, pref) -> pref to intent.getLongExtra(k, 0L) })
        (LiveStatusService.instance?.applyWatchConfig() ?: LiveStatusPrefs.readWatch(ctx)).toString()
      }
      "watchNow" -> LiveStatusService.instance?.let { svc -> svc.onWatchAlarm("debug") } ?: "service=off"
      "fallbackNow" -> LiveStatusService.instance?.let { svc -> svc.fallbackNow() } ?: "service=off"
      "pushPause" -> LiveStatusService.instance?.pushPause(intent.getLongExtra("ms", 30_000L)) ?: "service=off"
      else -> "unknown cmd=$cmd"
    }
  }
}
