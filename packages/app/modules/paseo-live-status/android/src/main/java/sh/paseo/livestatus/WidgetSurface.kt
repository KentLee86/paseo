package sh.paseo.livestatus

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.LocaleSpan
import java.util.Locale
import android.util.Log
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews

/** 위젯 프로바이더. 시스템 갱신(추가·부팅·1시간)은 마지막 스냅샷으로 다시 그린다. 서비스는 시작하지 않는다. */
class StatusWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) = WidgetSurface.renderNow(ctx, ids)

  override fun onAppWidgetOptionsChanged(ctx: Context, mgr: AppWidgetManager, id: Int, o: Bundle) =
    WidgetSurface.renderNow(ctx, intArrayOf(id))
}

/** 위젯 표면. 1초 합치기, 서명이 같으면 다시 그리지 않는다. */
object WidgetSurface : StatusSurface {
  private val coalescer = Coalescer(1_000) { ctx, s -> apply(ctx, s, null, force = false) }
  private var lastSignature: String? = null
  private var lastState: LockState? = null
  @Volatile var renders = 0
    private set

  override fun onSnapshot(ctx: Context, s: StatusSnapshot) = coalescer.submit(ctx, s)

  fun renderNow(ctx: Context, ids: IntArray?) = apply(ctx.applicationContext, StatusStore.current(ctx), ids, force = true)

  fun count(ctx: Context) = ids(ctx, AppWidgetManager.getInstance(ctx)).size

  fun pinSupported(ctx: Context) = AppWidgetManager.getInstance(ctx).isRequestPinAppWidgetSupported

  fun requestPin(ctx: Context): Boolean {
    val mgr = AppWidgetManager.getInstance(ctx)
    return mgr.isRequestPinAppWidgetSupported &&
      mgr.requestPinAppWidget(ComponentName(ctx, StatusWidgetProvider::class.java), null, null)
  }

  private fun ids(ctx: Context, mgr: AppWidgetManager) =
    mgr.getAppWidgetIds(ComponentName(ctx, StatusWidgetProvider::class.java))

  /** 통합 지침 3: 화면이 꺼진 동안의 STALE 은 마지막 그림(정상)을 유지한다. */
  private fun displayFreshness(ctx: Context): Freshness {
    val f = StatusStore.freshness(ctx)
    val interactive = ctx.getSystemService(PowerManager::class.java).isInteractive
    // push 가 켜져 있으면 화면 꺼짐 중 STALE 은 실제 끊김이라 그대로 그린다(plan 4.4).
    return if (f == Freshness.STALE && !interactive && lastState == LockState.NORMAL && !StatusStore.pushEnabled) Freshness.LIVE else f
  }

  private fun apply(ctx: Context, s: StatusSnapshot, only: IntArray?, force: Boolean) {
    val mgr = AppWidgetManager.getInstance(ctx)
    val target = only ?: ids(ctx, mgr)
    if (target.isEmpty()) return
    val p = LockPresentation.of(
      s, System.currentTimeMillis(), LiveStatusPrefs.lock(ctx), displayFreshness(ctx),
      enabled = LiveStatusPrefs.read(ctx).enabled,
      lastLiveMs = StatusStore.lastLiveAtWallClock(ctx),
    )
    if (!force && p.signature == lastSignature) return
    lastSignature = p.signature
    lastState = p.state
    renders++
    Log.i(LiveStatusService.TAG, "widget render ids=${target.size} state=${p.state} counts=${p.decision}/${p.review}/${p.running}")
    for (id in target) {
      runCatching { mgr.updateAppWidget(id, WidgetRenderer.render(ctx, p, mgr.getAppWidgetOptions(id))) }
        .onFailure { Log.w(LiveStatusService.TAG, "widget_failed ${it.javaClass.simpleName}: ${it.message}") }
    }
  }
}

/** 표시 모델 → RemoteViews. 크기별 고정 줄(0·2·5줄), 컬렉션 없음. */
internal object WidgetRenderer {
  enum class Size(val layout: Int, val maxRows: Int) {
    SMALL(R.layout.livestatus_widget_small, 0),
    MEDIUM(R.layout.livestatus_widget_medium, 2),
    LARGE(R.layout.livestatus_widget_large, 5),
  }

  // dp. 줄 하나가 약 41dp, 숫자 타일 머리가 약 86dp. 2줄은 높이 180dp, 5줄은 300dp 부터 들어간다(API 34 VM 4×2 = 224dp).
  private val SMALL_MIN = SizeF(100f, 40f)
  private val MEDIUM_MIN = SizeF(180f, 180f)
  private val LARGE_MIN = SizeF(180f, 300f)

  fun render(ctx: Context, p: LockPresentation, options: Bundle?): RemoteViews =
    if (Build.VERSION.SDK_INT >= 31) {
      RemoteViews(mapOf(SMALL_MIN to one(ctx, p, Size.SMALL), MEDIUM_MIN to one(ctx, p, Size.MEDIUM), LARGE_MIN to one(ctx, p, Size.LARGE)))
    } else {
      val w = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) ?: 250
      val h = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT) ?: 110
      one(
        ctx, p,
        when {
          w >= LARGE_MIN.width && h >= LARGE_MIN.height -> Size.LARGE
          w >= MEDIUM_MIN.width && h >= MEDIUM_MIN.height -> Size.MEDIUM
          else -> Size.SMALL
        },
      )
    }

  private fun one(ctx: Context, p: LockPresentation, size: Size): RemoteViews {
    val rv = RemoteViews(ctx.packageName, size.layout)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    rv.setOnClickPendingIntent(R.id.ls_root, PendingIntent.getActivity(ctx, 199, DeepLinks.appIntent(ctx), flags))
    val live = p.state == LockState.NORMAL
    val dim = ctx.getColor(R.color.livestatus_dim)
    fun numColor(n: Int, color: Int) = if (!live || n == 0) dim else ctx.getColor(color)
    val groups = listOf(
      Triple(R.id.ls_decision_count, p.decision, R.color.livestatus_decide) to R.string.livestatus_label_decision,
      Triple(R.id.ls_review_count, p.review, R.color.livestatus_review) to R.string.livestatus_label_review,
      Triple(R.id.ls_running_count, p.running, R.color.livestatus_ink) to R.string.livestatus_label_running,
    )
    val dotColors = listOf(R.color.livestatus_decide, R.color.livestatus_review, R.color.livestatus_running)
    groups.forEachIndexed { i, (g, labelRes) ->
      val (id, n, color) = g
      val label = ctx.getString(labelRes)
      if (size == Size.SMALL) {
        val text = SpannableString("$label $n")
        text.setSpan(ForegroundColorSpan(if (live) ctx.getColor(dotColors[i]) else dim), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        text.setSpan(LocaleSpan(Locale.ENGLISH), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) // ● 가 CJK 전각 글꼴로 커지지 않게
        text.setSpan(ForegroundColorSpan(numColor(n, color)), label.length + 1, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        rv.setTextViewText(id, text)
      } else {
        rv.setTextViewText(id, n.toString())
        rv.setTextColor(id, numColor(n, color))
      }
    }
    if (size != Size.SMALL) {
      listOf(R.id.ls_decision_label, R.id.ls_review_label, R.id.ls_running_label).forEachIndexed { i, id ->
        val label = SpannableString(ctx.getString(listOf(R.string.livestatus_label_decision, R.string.livestatus_label_review, R.string.livestatus_label_running)[i]))
        label.setSpan(ForegroundColorSpan(if (live) ctx.getColor(dotColors[i]) else dim), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        label.setSpan(LocaleSpan(Locale.ENGLISH), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        rv.setTextViewText(id, label)
      }
      rv.setInt(
        R.id.ls_decision_tile, "setBackgroundResource",
        if (live && p.decision > 0) R.drawable.livestatus_tile_bg_alert else R.drawable.livestatus_tile_bg,
      )
    }
    if (size.maxRows > 0) {
      rv.removeAllViews(R.id.ls_rows)
      val rows = if (p.detailFull && p.state != LockState.NO_SOURCE) p.rows.take(size.maxRows) else emptyList()
      rows.forEachIndexed { i, r ->
        val row = RemoteViews(ctx.packageName, R.layout.livestatus_widget_row)
        val barColor = when {
          !live -> R.color.livestatus_dim
          r.isError -> R.color.livestatus_error
          r.group == Group.DECISION -> R.color.livestatus_decide
          r.group == Group.REVIEW -> R.color.livestatus_review
          else -> R.color.livestatus_running
        }
        row.setInt(R.id.ls_row_bar, "setBackgroundColor", ctx.getColor(barColor))
        row.setTextViewText(R.id.ls_row_line1, r.line1)
        row.setTextViewText(R.id.ls_row_line2, r.line2)
        row.setOnClickPendingIntent(
          R.id.ls_row,
          PendingIntent.getActivity(ctx, 200 + i, DeepLinks.agentIntent(ctx, r.target.serverId, r.target.agentId), flags),
        )
        rv.addView(R.id.ls_rows, row)
      }
      val footer = p.widgetFooter(shownRows = rows.size)
      rv.setViewVisibility(R.id.ls_footer, if (footer == null) View.GONE else View.VISIBLE)
      footer?.let { rv.setTextViewText(R.id.ls_footer, it) }
    }
    return rv
  }
}
