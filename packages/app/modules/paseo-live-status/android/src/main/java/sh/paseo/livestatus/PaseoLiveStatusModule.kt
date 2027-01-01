package sh.paseo.livestatus

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import com.facebook.react.bridge.ReactContext
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** JS API. 경계: 계획 A C-1 표, 계획 B 9.1, `index.ts`. */
class PaseoLiveStatusModule : Module() {
  private val ctx: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()
  private var powerSave: PowerSave? = null

  override fun definition() = ModuleDefinition {
    Name("PaseoLiveStatus")
    Events("onWake", "onPowerSave")

    OnCreate {
      JsBridge.attach(this@PaseoLiveStatusModule, appContext.reactContext as? ReactContext)
      appContext.reactContext?.applicationContext?.let(DebugInject::ensureRegistered)
      powerSave = appContext.reactContext?.applicationContext?.let { c ->
        PowerSave(c) { on -> sendEvent("onPowerSave", mapOf("on" to on)) }.also { it.register() }
      }
    }
    OnDestroy {
      powerSave?.unregister()
      powerSave = null
      JsKeepAlive.reset()
      JsOneShot.reset()
      JsBridge.detach(this@PaseoLiveStatusModule)
    }
    OnActivityEntersForeground { appContext.reactContext?.applicationContext?.let { LiveStatusController.onAppForeground(it, true) } }
    OnActivityEntersBackground { appContext.reactContext?.applicationContext?.let { LiveStatusController.onAppForeground(it, false) } }

    Function("isPowerSaveMode") { PowerSave.isOn(ctx) }
    Function("getStatus") { LiveStatusController.status(ctx) }
    Function("setConfig") { patch: Map<String, Any?> ->
      LiveStatusController.applyConfig(ctx, patch)
      LiveStatusController.status(ctx)
    }
    Function("setSnapshot") { json: String -> StatusStore.update(ctx, json) }
    Function("jsReady") {
      JsBridge.jsReady = true
      LiveStatusService.instance?.sync("js_ready")
      Unit
    }
    Function("openOverlayPermissionSettings") {
      open(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, pkgUri()), fallback = detailsIntent())
    }
    Function("openAppDetailsSettings") { open(detailsIntent()) }
    Function("openNotificationSettings") {
      open(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName))
    }
    Function("requestIgnoreBatteryOptimizations") {
      open(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, pkgUri()), fallback = detailsIntent())
    }

    // rollout 계획 2.3: 플러그인 RPC 로 받은 ntfy 수신 설정. 토큰은 저장만 하고 돌려주지 않는다.
    Function("setPushConfig") { input: Map<String, Any?> ->
      val (cfg, err) = LiveStatusPrefs.parsePushInput(input)
      if (cfg == null) return@Function err
      val werr = LiveStatusPrefs.writePush(ctx, cfg.url, cfg.topic, cfg.token, cfg.keepaliveMs, cfg.source, cfg.rev)
      if (werr != null) return@Function werr
      // 서비스가 없으면 저장만 한다. 서비스가 시작할 때 applyPushConfig("create") 가 읽는다.
      LiveStatusService.instance?.applyPushConfig("js")
      null
    }
    Function("getPushConfig") {
      LiveStatusPrefs.readPush(ctx)?.let { c ->
        mapOf(
          "url" to c.url,
          "topic" to c.topic,
          "hasToken" to (c.token != null),
          "keepaliveMs" to c.keepaliveMs.toDouble(),
          "source" to (c.source ?: ""),
          "rev" to (c.rev ?: ""),
          "state" to (LiveStatusService.instance?.pushState() ?: "OFF"),
        )
      }
    }
    Function("clearPushConfig") {
      LiveStatusPrefs.writePush(ctx, "", null, null, 0L)
      LiveStatusService.instance?.applyPushConfig("js_clear")
      Unit
    }

    // 계획 B 9.1
    Function("getLockscreenState") { appContext.reactContext?.let { LockBridge.state(it.applicationContext) } }
    Function("setLockscreenPref") { key: String, value: String ->
      appContext.reactContext?.let { LockBridge.setPref(it.applicationContext, key, value) }
      Unit
    }
    Function("requestPinStatusWidget") {
      appContext.reactContext?.let { LockBridge.requestPinWidget(it.applicationContext) } ?: false
    }
    Function("openLockscreenSettings") { target: String ->
      appContext.reactContext?.let { LockBridge.openSettings(it.applicationContext, target) }
      Unit
    }
  }

  private fun pkgUri() = Uri.parse("package:${ctx.packageName}")

  private fun detailsIntent() = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri())

  private fun open(intent: Intent, fallback: Intent? = null) {
    fun launch(i: Intent) {
      val activity = appContext.currentActivity
      if (activity != null) activity.startActivity(i) else ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    try {
      launch(intent)
    } catch (e: ActivityNotFoundException) {
      if (fallback != null) launch(fallback) else throw e
    }
  }
}
