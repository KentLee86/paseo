package sh.paseo.livestatus

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/** 부팅 후 `startOnBoot && enabled` 면 서비스를 시작한다. specialUse 는 BOOT_COMPLETED 금지 타입이 아니다. */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
    val c = LiveStatusPrefs.read(ctx)
    Log.i(LiveStatusService.TAG, "boot action=${intent.action} enabled=${c.enabled} startOnBoot=${c.startOnBoot}")
    WidgetSurface.renderNow(ctx, null)
    if (c.enabled && c.startOnBoot) LiveStatusController.start(ctx.applicationContext, "boot")
  }
}
