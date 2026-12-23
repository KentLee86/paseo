package sh.paseo.livestatus

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PowerManager
import androidx.core.content.ContextCompat

/** 절전 모드 상태. JS 가 실행 표시의 움직임을 멈출지 정할 때 쓴다. 등록한 동안만 변경을 알린다. */
internal class PowerSave(private val ctx: Context, private val onChange: (Boolean) -> Unit) {
  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(c: Context, intent: Intent) = onChange(isOn(c))
  }

  // 시스템이 보내는 보호된 방송이라 비공개로 등록해도 온다.
  fun register() {
    val filter = IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
    ContextCompat.registerReceiver(ctx, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
  }

  fun unregister() = ctx.unregisterReceiver(receiver)

  companion object {
    fun isOn(ctx: Context): Boolean = ctx.getSystemService(PowerManager::class.java).isPowerSaveMode
  }
}
