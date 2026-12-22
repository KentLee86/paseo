package sh.paseo.livestatus.push

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log

/**
 * 화면 꺼짐 감시 알람(plan 4.5). 비정확 `setAndAllowWhileIdle` 이라 정확 알람 권한이 필요 없다.
 * 걸기: 화면 꺼짐(push 켜짐), 알람 처리 끝. 취소: 화면 켜짐, 서비스 종료, push 해제.
 */
internal class PushWatch(private val ctx: Context) {
  companion object {
    const val ACTION = "sh.paseo.livestatus.WATCH"
    private const val REQUEST_CODE = 4202
    private const val TAG = "PaseoLiveStatus"
  }

  @Volatile var armedAt = 0L
    private set
  @Volatile var triggerAt = 0L
    private set

  private fun pending(): PendingIntent = PendingIntent.getBroadcast(
    ctx, REQUEST_CODE, Intent(ACTION).setPackage(ctx.packageName).setClass(ctx, WatchAlarmReceiver::class.java),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )

  fun arm(triggerMs: Long, reason: String) {
    val am = ctx.getSystemService(AlarmManager::class.java) ?: return
    val now = SystemClock.elapsedRealtime()
    am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, now + triggerMs, pending())
    armedAt = now
    triggerAt = now + triggerMs
    Log.i(TAG, "watch arm in=${triggerMs}ms reason=$reason")
  }

  fun cancel(reason: String) {
    if (triggerAt == 0L) return
    ctx.getSystemService(AlarmManager::class.java)?.cancel(pending())
    armedAt = 0L
    triggerAt = 0L
    Log.i(TAG, "watch cancel reason=$reason")
  }

  val armed: Boolean get() = triggerAt > 0L
}
