package sh.paseo.livestatus

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock

/** 최소 간격으로 합쳐 메인 스레드에서 최신 값 하나만 실행한다. */
internal class Coalescer(private val minIntervalMs: Long, private val action: (Context, StatusSnapshot) -> Unit) {
  private val handler = Handler(Looper.getMainLooper())
  private val lock = Any()
  private var pending: Pair<Context, StatusSnapshot>? = null
  @Volatile private var lastRunAt = -minIntervalMs

  private val runner = Runnable {
    val p = synchronized(lock) { pending.also { pending = null } } ?: return@Runnable
    lastRunAt = SystemClock.uptimeMillis()
    action(p.first, p.second)
  }

  fun submit(ctx: Context, s: StatusSnapshot) {
    synchronized(lock) { pending = ctx.applicationContext to s }
    handler.removeCallbacks(runner)
    handler.postDelayed(runner, (lastRunAt + minIntervalMs - SystemClock.uptimeMillis()).coerceAtLeast(0))
  }

  fun cancel() {
    handler.removeCallbacks(runner)
    synchronized(lock) { pending = null }
  }
}
