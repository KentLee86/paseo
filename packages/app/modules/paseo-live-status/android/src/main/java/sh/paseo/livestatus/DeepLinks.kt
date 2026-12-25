package sh.paseo.livestatus

import android.content.Context
import android.content.Intent
import android.net.Uri

/** 형식: packages/protocol/src/internal-link.ts (`paseo://h/<enc>/agent/<enc>`). MainActivity 는 singleTask. */
object DeepLinks {
  fun agentUri(serverId: String, agentId: String): Uri =
    Uri.parse("paseo://h/${Uri.encode(serverId.trim())}/agent/${Uri.encode(agentId.trim())}")

  fun agentIntent(ctx: Context, serverId: String, agentId: String): Intent =
    Intent(Intent.ACTION_VIEW, agentUri(serverId, agentId))
      .setPackage(ctx.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

  fun appIntent(ctx: Context): Intent =
    (ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: Intent(Intent.ACTION_MAIN).setPackage(ctx.packageName))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
}
