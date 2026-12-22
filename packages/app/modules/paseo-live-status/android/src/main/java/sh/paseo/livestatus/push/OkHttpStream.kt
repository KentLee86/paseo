package sh.paseo.livestatus.push

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/** [NtfyChannel.Transport] 의 OkHttp 구현: 응답 본문을 줄 단위로 읽는다(OkHttp 디스패처 스레드에서 막혀 읽는다). */
internal object OkHttpStream : NtfyChannel.Transport {
  private val base: OkHttpClient by lazy { OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).build() }

  override fun open(url: String, token: String?, readTimeoutMs: Long, sink: NtfyChannel.Sink): NtfyChannel.Handle {
    val client = base.newBuilder().readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS).build()
    val req = Request.Builder().url(url).apply { token?.let { header("Authorization", "Bearer $it") } }.build()
    val call = client.newCall(req)
    call.enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) = sink.onDown("failure ${e.javaClass.simpleName}")

      override fun onResponse(call: Call, response: Response) {
        response.use { r ->
          if (!r.isSuccessful) {
            sink.onDown("http ${r.code}")
            return
          }
          sink.onOpen()
          try {
            val src = r.body?.source() ?: run { sink.onDown("no_body"); return }
            while (true) {
              val line = src.readUtf8Line() ?: break
              sink.onLine(line)
            }
            sink.onDown("eof")
          } catch (e: IOException) {
            sink.onDown("read ${e.javaClass.simpleName}")
          }
        }
      }
    })
    return NtfyChannel.Handle { call.cancel() }
  }
}

/** 메인 Looper 지연 실행. Doze 에서는 늦어지며 감시 알람·망 콜백이 깨운다. */
internal object MainScheduler : NtfyChannel.Scheduler {
  private val main = Handler(Looper.getMainLooper())
  override fun post(delayMs: Long, r: Runnable) { main.postDelayed(r, delayMs) }
  override fun cancel(r: Runnable) = main.removeCallbacks(r)
}

internal object SystemClocks : NtfyChannel.Clock {
  override fun elapsed() = SystemClock.elapsedRealtime()
  override fun wall() = System.currentTimeMillis()
}
