package sh.paseo.livestatus.overlay

import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import android.view.animation.PathInterpolator
import kotlin.math.abs

/**
 * 숨긴 창을 미끄러뜨려 꺼냈다가 잠시 뒤 되돌린다. 메인 스레드에서만 쓴다.
 *
 * 좌표가 아니라 진행률(0 = 숨은 자리, 1 = 다 나온 자리)을 움직인다. 나오는 도중 글이 바뀌어 창 폭이 달라져도
 * 쓰는 쪽이 새 폭으로 두 자리를 다시 잡으면 이어진다.
 *
 * ValueAnimator 를 쓰지 않는다. 시스템의 애니메이터 배율(개발자 옵션, 기기에 따라 절전 모드)이 길이를 줄이면
 * 창이 튀어나와 보인다. 이 창은 쓰던 화면 위에 저절로 나오므로 늘 같은 속도로 움직인다.
 */
internal class StashReveal(
  /** 사용자가 시스템 설정에서 애니메이션을 껐으면 false. 그때만 바로 끝 자리로 간다. */
  private val animate: () -> Boolean,
  private val onProgress: (Float) -> Unit,
  /** 숨은 자리로 다 돌아왔다. */
  private val onHidden: () -> Unit,
) : Choreographer.FrameCallback {
  enum class Phase { IDLE, OUT, HOLD, PAUSED, BACK }

  var phase = Phase.IDLE
    private set
  var progress = 0f
    private set
  /** 마지막으로 움직인 한 번의 프레임 수와 걸린 시간(dump 용). */
  var frames = 0
    private set
  var movedMs = 0L
    private set
  val active: Boolean get() = phase != Phase.IDLE

  private val main = Handler(Looper.getMainLooper())
  private val goBack = Runnable { move(Phase.BACK, 0f, BACK_MS) }
  private var holdMs = 0L
  private var from = 0f
  private var to = 0f
  private var durationMs = 0f
  private var startedAt = 0L

  /** 나온 것으로 친다. 창을 다시 재고 [play] 를 부르기 전 단계다. */
  fun open() {
    stop()
    phase = Phase.OUT
  }

  /** 다 나올 때까지 움직인 뒤 [holdMs] 동안 두었다가 되돌린다. 이미 나와 있으면 시간만 다시 잰다. */
  fun play(holdMs: Long) {
    this.holdMs = holdMs
    move(Phase.OUT, 1f, OUT_MS)
  }

  /** 만지거나 목록이 열린 동안 그 자리에 멈춘다. */
  fun pause() {
    if (!active) return
    stop()
    phase = Phase.PAUSED
  }

  /** 움직임 없이 끝낸다. [onHidden] 은 부르지 않는다. */
  fun cancel() {
    stop()
    phase = Phase.IDLE
    progress = 0f
  }

  private fun stop() {
    main.removeCallbacks(goBack)
    Choreographer.getInstance().removeFrameCallback(this)
  }

  private fun move(next: Phase, target: Float, fullMs: Long) {
    stop()
    phase = next
    from = progress
    to = target
    if (from == to) {
      arrive()
      return
    }
    durationMs = (fullMs * abs(to - from)).coerceAtLeast(MIN_MS)
    startedAt = 0L
    frames = 0
    if (animate()) Choreographer.getInstance().postFrameCallback(this) else step(1f)
  }

  override fun doFrame(frameTimeNanos: Long) {
    if (startedAt == 0L) startedAt = frameTimeNanos
    frames++
    movedMs = (frameTimeNanos - startedAt) / 1_000_000L
    step((movedMs / durationMs).coerceAtMost(1f))
  }

  private fun step(t: Float) {
    progress = if (t >= 1f) to else from + (to - from) * EASE.getInterpolation(t)
    onProgress(progress)
    if (t >= 1f) arrive() else Choreographer.getInstance().postFrameCallback(this)
  }

  private fun arrive() {
    if (to == 1f) {
      phase = Phase.HOLD
      main.postDelayed(goBack, holdMs)
    } else {
      phase = Phase.IDLE
      onHidden()
    }
  }

  companion object {
    const val OUT_MS = 420L
    const val BACK_MS = 360L
    private const val MIN_MS = 120f
    /** 천천히 출발해 길게 감속한다. 끝에서 튀지 않는다. */
    private val EASE = PathInterpolator(0.2f, 0f, 0f, 1f)
  }
}
