package sh.paseo.livestatus

import android.app.NotificationManager
import android.content.Context
import android.util.Log

/** 상태 알림 갱신. 1초 합치기, 서명이 같으면 게시하지 않는다. 새 결정이 생긴 갱신만 깨우기를 허용한다. */
object NotificationSurface : StatusSurface {
  private const val TAG = "PaseoLiveStatus"
  private val coalescer = Coalescer(1_000) { ctx, s -> post(ctx, s) }
  private var lastSignature: String? = null
  private var prevDecisionKeys: Set<String>? = null
  @Volatile var posts = 0
    private set

  override fun onSnapshot(ctx: Context, s: StatusSnapshot) = coalescer.submit(ctx, s)

  /** startForeground 로 게시한 내용을 기준으로 삼는다(같은 내용을 바로 다시 게시하지 않게). */
  internal fun noteStartForeground(p: LockPresentation) {
    lastSignature = p.signature
    prevDecisionKeys = p.decisionKeys
  }

  fun reset(ctx: Context) {
    coalescer.cancel()
    lastSignature = null
    prevDecisionKeys = null
    ctx.getSystemService(NotificationManager::class.java).cancel(StatusNotification.NOTIFICATION_ID)
  }

  private fun post(ctx: Context, s: StatusSnapshot) {
    val p = StatusNotification.presentation(ctx, s)
    val isNew = prevDecisionKeys?.let { (p.decisionKeys - it).isNotEmpty() } ?: false
    prevDecisionKeys = p.decisionKeys
    if (!isNew && p.signature == lastSignature) return
    lastSignature = p.signature
    posts++
    Log.i(TAG, "notify state=${p.state} counts=${p.decision}/${p.review}/${p.running} promote=${p.promote} alert=$isNew")
    ctx.getSystemService(NotificationManager::class.java)
      .notify(StatusNotification.NOTIFICATION_ID, StatusNotification.build(ctx, p, alert = isNew))
  }
}
