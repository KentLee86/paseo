package sh.paseo.livestatus

import android.content.Context

/** 서비스가 스냅샷을 나눠 주는 표면(알약·알림·위젯). 메인 스레드에서 불린다. */
interface StatusSurface {
  fun onSnapshot(ctx: Context, s: StatusSnapshot)
}
