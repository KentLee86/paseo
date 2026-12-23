package sh.paseo.livestatus

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * 부팅과 앱 업데이트 뒤 서비스를 다시 시작한다. 둘 다 백그라운드 FGS 시작이 허용되는 방송이고,
 * specialUse 는 BOOT_COMPLETED 금지 타입이 아니다.
 */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    val c = LiveStatusPrefs.read(ctx)
    val reason = restartReason(intent.action, c.enabled, c.startOnBoot)
    Log.i(LiveStatusService.TAG, "restart action=${intent.action} enabled=${c.enabled} startOnBoot=${c.startOnBoot} reason=$reason")
    if (intent.action !in ACTIONS) return
    WidgetSurface.renderNow(ctx, null)
    if (reason != null) LiveStatusController.start(ctx.applicationContext, reason)
  }

  internal companion object {
    private val ACTIONS = setOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED)

    /** 다시 시작할 이유. 업데이트는 켜져 있던 것을 이어 가는 것이라 `startOnBoot` 를 보지 않는다. */
    fun restartReason(action: String?, enabled: Boolean, startOnBoot: Boolean): String? = when {
      !enabled -> null
      action == Intent.ACTION_BOOT_COMPLETED && startOnBoot -> "boot"
      action == Intent.ACTION_MY_PACKAGE_REPLACED -> "package_replaced"
      else -> null
    }
  }
}
