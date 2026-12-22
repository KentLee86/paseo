package sh.paseo.livestatus

import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings

/** 계획 B 9.1 의 JS 함수 4개와 진단. */
object LockBridge {
  fun state(ctx: Context): Map<String, Any?> {
    val nm = ctx.getSystemService(NotificationManager::class.java)
    val prefs = LiveStatusPrefs.lock(ctx)
    return StatusNotification.promotionState(ctx) + mapOf(
      "notificationsEnabled" to nm.areNotificationsEnabled(),
      // 0 = 사용자가 채널을 끔. null = 채널이 아직 없음.
      "channelImportance" to nm.getNotificationChannel(StatusNotification.CHANNEL_ID)?.importance,
      "widgetCount" to WidgetSurface.count(ctx),
      "pinSupported" to WidgetSurface.pinSupported(ctx),
      "lockDetail" to if (prefs.detailFull) "full" else "counts",
      "promote" to prefs.promote,
    )
  }

  fun setPref(ctx: Context, key: String, value: String): Boolean {
    val ok = LiveStatusPrefs.setLock(ctx, key, value)
    if (ok) refreshAll(ctx)
    return ok
  }

  /** 설정이 바뀌었을 때 두 표면을 다시 그린다. 알림은 게시돼 있을 때만(서비스가 꺼져 있으면 새로 만들지 않는다). */
  fun refreshAll(ctx: Context) {
    val s = StatusStore.current(ctx)
    WidgetSurface.onSnapshot(ctx, s)
    val nm = ctx.getSystemService(NotificationManager::class.java)
    if (nm.activeNotifications.any { it.id == StatusNotification.NOTIFICATION_ID }) NotificationSurface.onSnapshot(ctx, s)
  }

  fun requestPinWidget(ctx: Context): Boolean = WidgetSurface.requestPin(ctx)

  /** target: "promotion" | "channel" | "app". 없는 화면이면 다음 후보로 내려간다. */
  fun openSettings(ctx: Context, target: String) {
    val pkg = ctx.packageName
    val candidates = buildList {
      if (target == "promotion" && Build.VERSION.SDK_INT >= 36) {
        add(Intent(Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, pkg))
      }
      if (target == "channel") {
        add(
          Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
            .putExtra(Settings.EXTRA_CHANNEL_ID, StatusNotification.CHANNEL_ID),
        )
      }
      add(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, pkg))
    }
    for (i in candidates) {
      try {
        ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return
      } catch (_: ActivityNotFoundException) {
      }
    }
  }
}
