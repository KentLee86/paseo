package sh.paseo.livestatus

import android.app.NotificationManager
import android.content.Context
import android.util.Log

/** 상태 알림 갱신. 1초 합치기, 서명이 같으면 게시하지 않는다. 새 결정이 생긴 갱신만 깨우기를 허용한다. */
object NotificationSurface : StatusSurface {
  private const val TAG = "PaseoLiveStatus"
  private val coalescer = Coalescer(1_000) { ctx, s -> post(ctx, s, force = false) }
  private var lastSignature: String? = null
  private var prevDecisionKeys: Set<String>? = null
  @Volatile var posts = 0
    private set
  @Volatile var lastPostedStyle: String? = null
    private set
  @Volatile var lastPostedExpandable: Boolean = false
    private set
  @Volatile var lastPostedRowCount: Int = 0
    private set

  override fun onSnapshot(ctx: Context, s: StatusSnapshot) = coalescer.submit(ctx, s)

  /** startForeground 로 게시한 내용을 기준으로 삼는다(같은 내용을 바로 다시 게시하지 않게). */
  internal fun noteStartForeground(p: LockPresentation) {
    lastSignature = p.signature
    prevDecisionKeys = p.decisionKeys
    recordPosted(p)
  }

  /** 설정·다크/라이트·글꼴 배율이 바뀌었을 때 게시 중인 알림만 즉시 다시 그린다. */
  fun refreshIfPosted(ctx: Context) {
    val nm = ctx.getSystemService(NotificationManager::class.java)
    if (nm.activeNotifications.any { it.id == StatusNotification.NOTIFICATION_ID }) {
      coalescer.cancel()
      post(ctx, StatusStore.current(ctx), force = true)
    }
  }

  fun reset(ctx: Context) {
    coalescer.cancel()
    lastSignature = null
    prevDecisionKeys = null
    lastPostedStyle = null
    lastPostedExpandable = false
    lastPostedRowCount = 0
    StatusNotification.cancelAllPickerIntents()
    ctx.getSystemService(NotificationManager::class.java).cancel(StatusNotification.NOTIFICATION_ID)
  }

  private fun recordPosted(p: LockPresentation) {
    lastPostedStyle = p.notificationStyle
    lastPostedExpandable = if (p.notificationStyle == LockPrefs.STYLE_PICKER) p.picker.expandable else p.lines != null
    lastPostedRowCount = if (p.notificationStyle == LockPrefs.STYLE_PICKER) p.picker.rows.size else (p.lines?.size ?: 0)
  }

  private fun post(ctx: Context, s: StatusSnapshot, force: Boolean) {
    val p = StatusNotification.presentation(ctx, s)
    val isNew = !force && (prevDecisionKeys?.let { (p.decisionKeys - it).isNotEmpty() } ?: false)
    prevDecisionKeys = p.decisionKeys
    if (!force && !isNew && p.signature == lastSignature) return
    lastSignature = p.signature
    recordPosted(p)
    posts++
    Log.i(
      TAG,
      "notify state=${p.state} counts=${p.decision}/${p.review}/${p.running} style=${p.notificationStyle} " +
        "pickerRows=${p.picker.rows.size} promote=${p.promote} alert=$isNew",
    )
    ctx.getSystemService(NotificationManager::class.java)
      .notify(StatusNotification.NOTIFICATION_ID, StatusNotification.build(ctx, p, alert = isNew))
  }
}
