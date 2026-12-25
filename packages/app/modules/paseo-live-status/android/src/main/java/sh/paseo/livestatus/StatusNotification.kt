package sh.paseo.livestatus

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import androidx.annotation.RequiresApi

/** 상태 알림(= FGS 알림 = Live Update 원본). 채널·빌더·승격·진단. */
object StatusNotification {
  const val CHANNEL_ID = "paseo_live_status"
  const val NOTIFICATION_ID = 4201
  /** API 36.1 공개 상수. compileSdk 36 의 android.jar 에 없어 문자열로 쓴다. */
  private const val EXTRA_REQUEST_PROMOTED_ONGOING = "android.requestPromotedOngoing"

  fun ensureChannel(ctx: Context) {
    val nm = ctx.getSystemService(NotificationManager::class.java)
    if (nm.getNotificationChannel(CHANNEL_ID) != null) return
    nm.createNotificationChannel(
      NotificationChannel(CHANNEL_ID, ctx.getString(R.string.livestatus_channel_name), NotificationManager.IMPORTANCE_DEFAULT).apply {
        description = ctx.getString(R.string.livestatus_channel_description)
        setSound(null, null)
        enableVibration(false)
        enableLights(false)
        setShowBadge(false)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      },
    )
  }

  fun presentation(ctx: Context, snapshot: StatusSnapshot): LockPresentation =
    LockPresentation.of(snapshot, System.currentTimeMillis(), LiveStatusPrefs.lock(ctx), StatusStore.freshness(ctx),
      lastLiveMs = StatusStore.lastLiveAtWallClock(ctx), fontScale = ctx.resources.configuration.fontScale)

  /** 서비스의 startForeground 용. 깨우기 없음. */
  fun build(ctx: Context, snapshot: StatusSnapshot): Notification = build(ctx, presentation(ctx, snapshot), alert = false)

  internal fun build(ctx: Context, p: LockPresentation, alert: Boolean): Notification {
    ensureChannel(ctx)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    fun open(req: Int, t: Target?) = PendingIntent.getActivity(
      ctx, req,
      if (t != null) DeepLinks.agentIntent(ctx, t.serverId, t.agentId) else DeepLinks.appIntent(ctx),
      flags,
    )
    val actionIcon = Icon.createWithResource(ctx, R.drawable.livestatus_ic_stat)
    val b = Notification.Builder(ctx, CHANNEL_ID)
      .setSmallIcon(if (p.accent == Accent.DECISION) R.drawable.livestatus_ic_stat_alert else R.drawable.livestatus_ic_stat)
      .setColor(
        ctx.getColor(
          when (p.accent) {
            Accent.DECISION -> R.color.livestatus_decide
            Accent.REVIEW -> R.color.livestatus_review
            Accent.RUNNING -> R.color.livestatus_running
            Accent.IDLE -> R.color.livestatus_muted
          },
        ),
      )
      .setContentTitle(p.title)
      .setContentText(p.text)
      .setSubText(p.subText)
      .setWhen(p.whenMs)
      .setShowWhen(true)
      .setOngoing(true)
      .setOnlyAlertOnce(!alert)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setCategory(Notification.CATEGORY_STATUS)
      .setLocalOnly(true)
      .setAllowSystemGeneratedContextualActions(false)
      .setContentIntent(open(100, p.primary))
      .addAction(Notification.Action.Builder(actionIcon, ctx.getString(R.string.livestatus_action_open_app), open(101, null)).build())
    p.secondary?.let {
      b.addAction(
        Notification.Action.Builder(
          actionIcon,
          ctx.getString(R.string.livestatus_action_open_chat, LockPresentation.clip(it.title, 10)),
          open(102, it.target),
        ).build(),
      )
    }
    p.lines?.let { b.setStyle(Notification.BigTextStyle().bigText(styledLines(it, p.moreLine))) }
    if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    if (Build.VERSION.SDK_INT >= 36) Api36.decorate(b, p.chip, p.promote)
    return b.build()
  }

  /** 제목은 굵게, 보조 글은 작게. 글자색은 시스템 알림 테마(다크·라이트)에 맡긴다. */
  private fun styledLines(lines: List<NotifLine>, more: String?): CharSequence {
    val out = SpannableStringBuilder()
    for (l in lines) {
      if (out.isNotEmpty()) out.append('\n')
      out.append(l.dot).append(' ')
      out.append(l.title, StyleSpan(Typeface.BOLD), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      if (l.extra.isNotEmpty()) out.append("  ").append(l.extra, RelativeSizeSpan(0.86f), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    more?.let { out.append('\n').append(it, RelativeSizeSpan(0.86f), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
    return out
  }

  /** JS 설정 화면·adb 진단용. */
  fun promotionState(ctx: Context): Map<String, Any?> {
    val nm = ctx.getSystemService(NotificationManager::class.java)
    val posted = nm.activeNotifications.firstOrNull { it.id == NOTIFICATION_ID }?.notification
    val api36 = Build.VERSION.SDK_INT >= 36
    return mapOf(
      "sdkInt" to Build.VERSION.SDK_INT,
      "sdkIntFull" to if (api36) Api36.sdkIntFull() else null,
      "posted" to (posted != null),
      "canPost" to if (api36) Api36.canPost(nm) else null,
      "promotable" to if (api36 && posted != null) Api36.promotable(posted) else null,
      "promotedNow" to (api36 && posted != null && Api36.promoted(posted)),
    )
  }

  @RequiresApi(36)
  private object Api36 {
    fun decorate(b: Notification.Builder, chip: String?, promote: Boolean) {
      b.setShortCriticalText(if (promote) chip else null)
      b.addExtras(Bundle().apply { putBoolean(EXTRA_REQUEST_PROMOTED_ONGOING, promote) })
    }
    fun canPost(nm: NotificationManager) = nm.canPostPromotedNotifications()
    fun promotable(n: Notification) = n.hasPromotableCharacteristics()
    fun promoted(n: Notification) = n.flags and Notification.FLAG_PROMOTED_ONGOING != 0
    fun sdkIntFull() = Build.VERSION.SDK_INT_FULL
  }
}
