package sh.paseo.livestatus.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import sh.paseo.livestatus.LiveStatusService

/** 감시 알람 수신. 서비스가 없으면(프로세스만 깨어남) 아무것도 하지 않는다. */
class WatchAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val svc = LiveStatusService.instance
    if (svc == null) {
      Log.i("PaseoLiveStatus", "watch alarm without service")
      return
    }
    svc.onWatchAlarm("alarm")
  }
}
