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
import android.view.View
import android.widget.RemoteViews
import androidx.annotation.RequiresApi

/** 상태 알림(= FGS 알림 = Live Update 원본). 채널·빌더·승격·진단. */
object StatusNotification {
  const val CHANNEL_ID = "paseo_live_status"
  const val NOTIFICATION_ID = 4201
  /** API 36.1 공개 상수. compileSdk 36 의 android.jar 에 없어 문자열로 쓴다. */
  private const val EXTRA_REQUEST_PROMOTED_ONGOING = "android.requestPromotedOngoing"
  private const val APP_INTENT_KEY = "app"
  private val pickerIntents = PickerIntentTracker<PendingIntent> { it.cancel() }

  private data class RowIds(val row: Int, val bar: Int, val title: Int, val meta: Int)
  private val ROW_SLOT_IDS = listOf(
    RowIds(R.id.ls_notif_row_0, R.id.ls_notif_bar_0, R.id.ls_notif_title_0, R.id.ls_notif_meta_0),
    RowIds(R.id.ls_notif_row_1, R.id.ls_notif_bar_1, R.id.ls_notif_title_1, R.id.ls_notif_meta_1),
    RowIds(R.id.ls_notif_row_2, R.id.ls_notif_bar_2, R.id.ls_notif_title_2, R.id.ls_notif_meta_2),
    RowIds(R.id.ls_notif_row_3, R.id.ls_notif_bar_3, R.id.ls_notif_title_3, R.id.ls_notif_meta_3),
    RowIds(R.id.ls_notif_row_4, R.id.ls_notif_bar_4, R.id.ls_notif_title_4, R.id.ls_notif_meta_4),
  )

  internal fun cancelAllPickerIntents() = pickerIntents.cancelAll()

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
    val isPicker = p.notificationStyle == LockPrefs.STYLE_PICKER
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
      .setSubText(if (isPicker) null else p.subText)
      .setWhen(p.whenMs)
      .setShowWhen(true)
      .setOngoing(true)
      .setOnlyAlertOnce(!alert)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setCategory(Notification.CATEGORY_STATUS)
      .setLocalOnly(true)
      .setAllowSystemGeneratedContextualActions(false)
      .setContentIntent(open(100, p.primary))

    if (isPicker) {
      applyPickerStyle(ctx, b, p, flags)
    } else {
      applyLiveUpdateStyle(ctx, b, p, ::open)
    }
    if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    return b.build()
  }

  private fun applyPickerStyle(ctx: Context, b: Notification.Builder, p: LockPresentation, flags: Int) {
    val desired = LinkedHashMap<Int, String>()
    if (p.picker.expandable) {
      desired[LockPresentation.PICKER_HEADER_REQ] = APP_INTENT_KEY
      for (row in p.picker.rows) {
        desired[row.requestCode] = row.intentKey
      }
      if (p.picker.footerText != null) {
        desired[LockPresentation.PICKER_FOOTER_REQ] = APP_INTENT_KEY
      }
    }
    pickerIntents.prepare(desired)

    // Keep the picker in its own group. Promoted Live Updates must stay ungrouped.
    b.setGroup(CHANNEL_ID)
    b.setStyle(Notification.DecoratedCustomViewStyle())
    b.setCustomContentView(buildCollapsedRemoteViews(ctx, p))
    if (p.picker.expandable) {
      b.setCustomBigContentView(buildExpandedRemoteViews(ctx, p, flags))
    }
    if (Build.VERSION.SDK_INT >= 36) Api36.decorate(b, chip = null, promote = false)
  }

  private fun applyLiveUpdateStyle(
    ctx: Context,
    b: Notification.Builder,
    p: LockPresentation,
    open: (Int, Target?) -> PendingIntent,
  ) {
    pickerIntents.cancelAll()
    val actionIcon = Icon.createWithResource(ctx, R.drawable.livestatus_ic_stat)
    b.addAction(Notification.Action.Builder(actionIcon, ctx.getString(R.string.livestatus_action_open_app), open(101, null)).build())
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
    if (Build.VERSION.SDK_INT >= 36) Api36.decorate(b, p.chip, p.promote)
  }

  private fun buildCollapsedRemoteViews(ctx: Context, p: LockPresentation): RemoteViews {
    val rv = RemoteViews(ctx.packageName, R.layout.livestatus_notif_collapsed)
    val live = p.state == LockState.NORMAL
    if (p.picker.collapsedCounts) {
      rv.setViewVisibility(R.id.ls_notif_counts_row, View.VISIBLE)
      rv.setViewVisibility(R.id.ls_notif_status_text, View.GONE)
      bindCountChips(
        ctx = ctx,
        rv = rv,
        p = p,
        live = live,
        decisionIds = Triple(R.id.ls_notif_chip_decision, R.id.ls_notif_dot_decision, R.id.ls_notif_text_decision),
        reviewIds = Triple(R.id.ls_notif_chip_review, R.id.ls_notif_dot_review, R.id.ls_notif_text_review),
        runningIds = Triple(R.id.ls_notif_chip_running, R.id.ls_notif_dot_running, R.id.ls_notif_text_running),
      )
    } else {
      rv.setViewVisibility(R.id.ls_notif_counts_row, View.GONE)
      rv.setViewVisibility(R.id.ls_notif_status_text, View.VISIBLE)
      rv.setTextViewText(R.id.ls_notif_status_text, p.picker.collapsedText ?: "")
    }
    val sub = p.picker.collapsedSubText
    rv.setViewVisibility(R.id.ls_notif_subtext, if (sub != null) View.VISIBLE else View.GONE)
    rv.setTextViewText(R.id.ls_notif_subtext, sub ?: "")
    return rv
  }

  private fun buildExpandedRemoteViews(ctx: Context, p: LockPresentation, flags: Int): RemoteViews {
    val rv = RemoteViews(ctx.packageName, R.layout.livestatus_notif_expanded)
    val live = p.state == LockState.NORMAL
    bindCountChips(
      ctx = ctx,
      rv = rv,
      p = p,
      live = live,
      decisionIds = Triple(R.id.ls_notif_exp_chip_decision, R.id.ls_notif_exp_dot_decision, R.id.ls_notif_exp_text_decision),
      reviewIds = Triple(R.id.ls_notif_exp_chip_review, R.id.ls_notif_exp_dot_review, R.id.ls_notif_exp_text_review),
      runningIds = Triple(R.id.ls_notif_exp_chip_running, R.id.ls_notif_exp_dot_running, R.id.ls_notif_exp_text_running),
    )
    val hint = if (p.state == LockState.STALE && p.staleLabel != null) {
      p.staleLabel
    } else {
      ctx.getString(R.string.livestatus_notif_open_app_short)
    }
    rv.setTextViewText(R.id.ls_notif_exp_hint, hint)

    val headerPi = PendingIntent.getActivity(ctx, LockPresentation.PICKER_HEADER_REQ, DeepLinks.appIntent(ctx), flags)
    pickerIntents.record(LockPresentation.PICKER_HEADER_REQ, APP_INTENT_KEY, headerPi)
    rv.setOnClickPendingIntent(R.id.ls_notif_header, headerPi)

    for (idx in ROW_SLOT_IDS.indices) {
      val ids = ROW_SLOT_IDS[idx]
      val row = p.picker.rows.getOrNull(idx)
      if (row != null) {
        rv.setViewVisibility(ids.row, View.VISIBLE)
        rv.setImageViewResource(ids.bar, barDrawableFor(row, live))
        rv.setTextViewText(ids.title, row.title)
        if (row.meta.isNotEmpty()) {
          rv.setViewVisibility(ids.meta, View.VISIBLE)
          rv.setTextViewText(ids.meta, row.meta)
        } else {
          rv.setViewVisibility(ids.meta, View.GONE)
          rv.setTextViewText(ids.meta, "")
        }
        val rowPi = PendingIntent.getActivity(
          ctx,
          row.requestCode,
          DeepLinks.agentIntent(ctx, row.target.serverId, row.target.agentId),
          flags,
        )
        pickerIntents.record(row.requestCode, row.intentKey, rowPi)
        rv.setOnClickPendingIntent(ids.row, rowPi)
      } else {
        rv.setViewVisibility(ids.row, View.GONE)
        rv.setTextViewText(ids.title, "")
        rv.setTextViewText(ids.meta, "")
        rv.setOnClickPendingIntent(ids.row, null)
      }
    }

    val extraCount = p.total - p.picker.rows.size
    if (p.picker.footerText != null && extraCount > 0) {
      rv.setViewVisibility(R.id.ls_notif_footer, View.VISIBLE)
      rv.setTextViewText(R.id.ls_notif_footer, ctx.getString(R.string.livestatus_notif_more_open, extraCount))
      val footerPi = PendingIntent.getActivity(ctx, LockPresentation.PICKER_FOOTER_REQ, DeepLinks.appIntent(ctx), flags)
      pickerIntents.record(LockPresentation.PICKER_FOOTER_REQ, APP_INTENT_KEY, footerPi)
      rv.setOnClickPendingIntent(R.id.ls_notif_footer, footerPi)
    } else {
      rv.setViewVisibility(R.id.ls_notif_footer, View.GONE)
      rv.setTextViewText(R.id.ls_notif_footer, "")
      rv.setOnClickPendingIntent(R.id.ls_notif_footer, null)
    }
    return rv
  }

  private fun bindCountChips(
    ctx: Context,
    rv: RemoteViews,
    p: LockPresentation,
    live: Boolean,
    decisionIds: Triple<Int, Int, Int>,
    reviewIds: Triple<Int, Int, Int>,
    runningIds: Triple<Int, Int, Int>,
  ) {
    val specs = listOf(
      Triple(decisionIds, p.decision, R.drawable.livestatus_notif_dot_decide to R.string.livestatus_notif_chip_decision),
      Triple(reviewIds, p.review, R.drawable.livestatus_notif_dot_review to R.string.livestatus_notif_chip_review),
      Triple(runningIds, p.running, R.drawable.livestatus_notif_dot_running to R.string.livestatus_notif_chip_running),
    )
    for ((ids, count, res) in specs) {
      val (chipId, dotId, textId) = ids
      val (dotRes, strRes) = res
      if (count > 0) {
        rv.setViewVisibility(chipId, View.VISIBLE)
        rv.setImageViewResource(dotId, if (live) dotRes else R.drawable.livestatus_notif_dot_dim)
        rv.setTextViewText(textId, ctx.getString(strRes, count))
      } else {
        rv.setViewVisibility(chipId, View.GONE)
      }
    }
  }

  private fun barDrawableFor(row: NotifPickerRow, live: Boolean): Int = when {
    !live -> R.drawable.livestatus_notif_bar_dim
    row.isError -> R.drawable.livestatus_notif_bar_error
    row.group == Group.DECISION -> R.drawable.livestatus_notif_bar_decide
    row.group == Group.REVIEW -> R.drawable.livestatus_notif_bar_review
    else -> R.drawable.livestatus_notif_bar_running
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
      "postedStyle" to if (posted != null) NotificationSurface.lastPostedStyle else null,
      "postedExpandable" to (posted != null && NotificationSurface.lastPostedExpandable),
      "postedRowCount" to if (posted != null) NotificationSurface.lastPostedRowCount else 0,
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
