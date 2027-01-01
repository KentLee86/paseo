package sh.paseo.livestatus

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import androidx.core.content.ContextCompat

/** 서비스 시작·중지, 상태 조회, 앱 전면 여부. */
internal object LiveStatusController {
  @Volatile var appForeground = false
    private set

  fun status(ctx: Context): Map<String, Any> {
    val c = LiveStatusPrefs.read(ctx)
    val pm = ctx.getSystemService(PowerManager::class.java)
    return mapOf(
      "enabled" to c.enabled,
      "overlay" to c.overlay,
      "showInApp" to c.showInApp,
      "startOnBoot" to c.startOnBoot,
      "overlayOpacity" to c.overlayOpacity,
      "overlayStashStyle" to c.overlayStashStyle,
      "overlayReveal" to c.overlayReveal,
      "overlayRevealSeconds" to c.overlayRevealSeconds,
      "canDrawOverlays" to Settings.canDrawOverlays(ctx),
      "notificationsEnabled" to ctx.getSystemService(NotificationManager::class.java).areNotificationsEnabled(),
      "ignoringBatteryOptimizations" to pm.isIgnoringBatteryOptimizations(ctx.packageName),
      "serviceRunning" to LiveStatusService.isRunning,
      "testInject" to DebugInject.allowed(ctx),
    )
  }

  fun applyConfig(ctx: Context, patch: Map<String, Any?>) {
    LiveStatusPrefs.write(ctx, patch)
    if (LiveStatusPrefs.read(ctx).enabled) start(ctx, "config") else stop(ctx)
    // 위젯은 서비스와 따로 산다. 끄기/켜기를 위젯 문구(꺼짐 안내)에 바로 반영한다.
    WidgetSurface.renderNow(ctx, null)
  }

  fun onAppForeground(ctx: Context, fg: Boolean) {
    appForeground = fg
    if (fg) start(ctx, "app_foreground") else LiveStatusService.instance?.sync("app_background")
  }

  fun start(ctx: Context, reason: String) {
    if (!LiveStatusPrefs.read(ctx).enabled) return
    LiveStatusService.instance?.let { it.sync(reason); return }
    runCatching { ContextCompat.startForegroundService(ctx, Intent(ctx, LiveStatusService::class.java)) }
      .onSuccess { Log.i(LiveStatusService.TAG, "start requested reason=$reason") }
      .onFailure { Log.w(LiveStatusService.TAG, "start_denied reason=$reason ${it.javaClass.simpleName}") }
  }

  fun stop(ctx: Context) {
    ctx.stopService(Intent(ctx, LiveStatusService::class.java))
  }
}
