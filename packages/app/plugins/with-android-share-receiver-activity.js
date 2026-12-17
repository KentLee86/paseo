const fs = require("node:fs");
const path = require("node:path");
const { withBaseMod, withDangerousMod } = require("expo/config-plugins");

const MAIN_ACTIVITY_NAME = ".MainActivity";
const SHARE_RECEIVER_ACTIVITY_NAME = ".ShareReceiverActivity";
const SHARE_ACTIONS = new Set([
  "android.intent.action.SEND",
  "android.intent.action.SEND_MULTIPLE",
]);
const PACKAGE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)+$/;

function isShareIntentFilter(filter) {
  if (!filter || typeof filter !== "object") {
    return false;
  }
  if (filter.$?.["expo-sharing-intent-filters"] === "true") {
    return true;
  }
  const actions = Array.isArray(filter.action) ? filter.action : [];
  return actions.some((entry) => SHARE_ACTIONS.has(entry?.$?.["android:name"]));
}

function normalizeShareFilter(filter) {
  if (!filter.$ || !("expo-sharing-intent-filters" in filter.$)) {
    return filter;
  }
  const { "expo-sharing-intent-filters": _ignored, ...restAttrs } = filter.$;
  if (Object.keys(restAttrs).length === 0) {
    const { $: _attrs, ...restFilter } = filter;
    return restFilter;
  }
  return { ...filter, $: restAttrs };
}

function configureAndroidShareReceiverManifest(manifest) {
  const application = manifest?.manifest?.application?.[0];
  const activities = application?.activity;
  if (!Array.isArray(activities)) {
    throw new Error("withAndroidShareReceiverActivity could not find application activities");
  }

  const mainActivityIndex = activities.findIndex(
    (entry) => entry?.$?.["android:name"] === MAIN_ACTIVITY_NAME,
  );
  if (mainActivityIndex < 0) {
    throw new Error("withAndroidShareReceiverActivity could not find .MainActivity");
  }

  const mainActivity = activities[mainActivityIndex];
  const existingMainFilters = Array.isArray(mainActivity["intent-filter"])
    ? mainActivity["intent-filter"]
    : [];
  const extractedFilters = existingMainFilters
    .filter(isShareIntentFilter)
    .map(normalizeShareFilter);
  const remainingMainFilters = existingMainFilters.filter((filter) => !isShareIntentFilter(filter));

  const existingReceiverIndex = activities.findIndex(
    (entry) => entry?.$?.["android:name"] === SHARE_RECEIVER_ACTIVITY_NAME,
  );
  const existingReceiverFilters =
    existingReceiverIndex >= 0 && Array.isArray(activities[existingReceiverIndex]["intent-filter"])
      ? activities[existingReceiverIndex]["intent-filter"].filter(isShareIntentFilter)
      : [];

  const shareFilters = extractedFilters.length > 0 ? extractedFilters : existingReceiverFilters;
  if (shareFilters.length === 0) {
    throw new Error(
      "withAndroidShareReceiverActivity expected expo-sharing SEND/SEND_MULTIPLE filters on .MainActivity",
    );
  }

  mainActivity["intent-filter"] = remainingMainFilters;

  const receiverActivity = {
    $: {
      "android:name": SHARE_RECEIVER_ACTIVITY_NAME,
      "android:exported": "true",
      "android:theme": "@android:style/Theme.Translucent.NoTitleBar",
      "android:noHistory": "true",
      "android:excludeFromRecents": "true",
      "android:taskAffinity": "",
      "android:finishOnTaskLaunch": "true",
    },
    "intent-filter": shareFilters,
  };

  if (existingReceiverIndex >= 0) {
    activities[existingReceiverIndex] = receiverActivity;
  } else {
    activities.splice(mainActivityIndex + 1, 0, receiverActivity);
  }

  return manifest;
}

function renderShareReceiverActivitySource(packageName) {
  if (typeof packageName !== "string" || !PACKAGE_NAME_PATTERN.test(packageName)) {
    throw new Error(`Invalid Android package name for ShareReceiverActivity: ${String(packageName)}`);
  }

  return `package ${packageName}

import android.app.Activity
import android.content.ClipData
import android.content.ComponentName
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle

// Receives ACTION_SEND / ACTION_SEND_MULTIPLE outside MainActivity so callers using
// startActivityForResult cannot spawn a second React Native MainActivity inside their own task.
class ShareReceiverActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val forwardIntent = buildMainActivityShareIntent(this, intent)
    if (forwardIntent != null) {
      try {
        startActivity(forwardIntent)
      } catch (error: SecurityException) {
        if ((forwardIntent.flags and PRESERVED_URI_FLAGS) == 0) {
          throw error
        }
        forwardIntent.flags = forwardIntent.flags and PRESERVED_URI_FLAGS.inv()
        startActivity(forwardIntent)
      }
      setResult(RESULT_OK)
    }
    finish()
  }

  companion object {
    private const val PRESERVED_URI_FLAGS =
      Intent.FLAG_GRANT_READ_URI_PERMISSION or
        Intent.FLAG_GRANT_PREFIX_URI_PERMISSION or
        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION

    internal fun buildMainActivityShareIntent(context: Context, incoming: Intent?): Intent? {
      if (incoming == null) return null
      val action = incoming.action
      if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return null
      val mimeType = incoming.type ?: return null

      return Intent(action).apply {
        component = ComponentName(context, MainActivity::class.java)
        setPackage(context.packageName)
        type = mimeType
        copyShareExtras(incoming, this)
        val clip =
          if (hasClipUri(incoming.clipData)) {
            incoming.clipData
          } else {
            buildStreamClipData(incoming) ?: incoming.clipData
          }
        if (clip != null) {
          clipData = clip
        }
        var targetFlags =
          Intent.FLAG_ACTIVITY_NEW_TASK or
            Intent.FLAG_ACTIVITY_CLEAR_TOP or
            Intent.FLAG_ACTIVITY_SINGLE_TOP or
            (incoming.flags and PRESERVED_URI_FLAGS)
        if (hasContentClipUri(clip)) {
          targetFlags = targetFlags or Intent.FLAG_GRANT_READ_URI_PERMISSION
        }
        flags = targetFlags
      }
    }

    private fun copyShareExtras(incoming: Intent, target: Intent) {
      try {
        incoming.extras?.let { target.putExtras(Bundle(it)) }
        return
      } catch (_: RuntimeException) {
        // Fall back to standard share fields if a sender attached a custom Parcelable extra.
      }
      safeStringExtra(incoming, Intent.EXTRA_TEXT)?.let { target.putExtra(Intent.EXTRA_TEXT, it) }
      safeStringExtra(incoming, Intent.EXTRA_SUBJECT)?.let { target.putExtra(Intent.EXTRA_SUBJECT, it) }
      safeStringExtra(incoming, Intent.EXTRA_TITLE)?.let { target.putExtra(Intent.EXTRA_TITLE, it) }
      when (incoming.action) {
        Intent.ACTION_SEND -> extractStreamUris(incoming).firstOrNull()?.let {
          target.putExtra(Intent.EXTRA_STREAM, it)
        }
        Intent.ACTION_SEND_MULTIPLE -> {
          val uris = ArrayList(extractStreamUris(incoming))
          if (uris.isNotEmpty()) {
            target.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
          }
        }
      }
    }

    private fun safeStringExtra(intent: Intent, key: String): String? =
      try {
        intent.getStringExtra(key)
      } catch (_: RuntimeException) {
        null
      }

    private fun hasClipUri(clip: ClipData?): Boolean {
      if (clip == null) return false
      for (index in 0 until clip.itemCount) {
        if (clip.getItemAt(index)?.uri != null) return true
      }
      return false
    }

    private fun hasContentClipUri(clip: ClipData?): Boolean {
      if (clip == null) return false
      for (index in 0 until clip.itemCount) {
        if (clip.getItemAt(index)?.uri?.scheme == ContentResolver.SCHEME_CONTENT) return true
      }
      return false
    }

    private fun buildStreamClipData(intent: Intent): ClipData? {
      val uris = extractStreamUris(intent)
      if (uris.isEmpty()) return null
      val clip = ClipData.newRawUri("shared", uris[0])
      for (index in 1 until uris.size) {
        clip.addItem(ClipData.Item(uris[index]))
      }
      return clip
    }

    private fun extractStreamUris(intent: Intent): List<Uri> =
      try {
        when (intent.action) {
          Intent.ACTION_SEND -> {
            val uri =
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
              } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_STREAM)
              }
            listOfNotNull(uri)
          }
          Intent.ACTION_SEND_MULTIPLE -> {
            val list =
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
              } else {
                @Suppress("DEPRECATION")
                intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
              }
            list?.filterNotNull().orEmpty()
          }
          else -> emptyList()
        }
      } catch (_: RuntimeException) {
        emptyList()
      }
  }
}
`;
}

function withAndroidShareReceiverActivity(config) {
  // Run after expo-sharing's manifest mod (which sits in nextMod when listed earlier in plugins)
  // so SEND / SEND_MULTIPLE filters are always moved off .MainActivity onto .ShareReceiverActivity.
  const withManifest = withBaseMod(config, {
    platform: "android",
    mod: "manifest",
    isProvider: false,
    isIntrospective: true,
    async action(modConfig) {
      const { nextMod, ...modRequest } = modConfig.modRequest;
      const results = await nextMod({ ...modConfig, modRequest });
      results.modResults = configureAndroidShareReceiverManifest(results.modResults);
      return results;
    },
  });

  return withDangerousMod(withManifest, [
    "android",
    async (modConfig) => {
      const packageName = modConfig.android?.package;
      const source = renderShareReceiverActivitySource(packageName);
      const outputDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "java",
        ...packageName.split("."),
      );
      fs.mkdirSync(outputDir, { recursive: true });
      fs.writeFileSync(path.join(outputDir, "ShareReceiverActivity.kt"), source, "utf8");
      return modConfig;
    },
  ]);
}

module.exports = withAndroidShareReceiverActivity;
module.exports.configureAndroidShareReceiverManifest = configureAndroidShareReceiverManifest;
module.exports.renderShareReceiverActivitySource = renderShareReceiverActivitySource;
