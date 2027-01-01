import type {
  LiveStatusPushConfigState,
  LockscreenState,
} from "../../modules/paseo-live-status";
import type { LiveStatusSettingsStrings } from "./strings";

function statusText(
  config: LiveStatusPushConfigState | null,
  strings: LiveStatusSettingsStrings,
): string {
  if (!config || config.state === "OFF") return strings.pushOff;
  if (config.state === "OPEN") return strings.pushConnected;
  if (config.state === "AUTH") return strings.pushAuthError;
  return strings.pushConnecting;
}

/** "Connected · gtr9": the push channel state and the host that handed out the config. */
export function pushConfigHint(
  config: LiveStatusPushConfigState | null,
  hostLabel: (serverId: string) => string | null,
  strings: LiveStatusSettingsStrings,
): string {
  const status = statusText(config, strings);
  if (!config?.source) return status;
  return `${status} · ${hostLabel(config.source) ?? config.source}`;
}

/** Only API 36+ (`canPost !== null`) supports choosing between collapsible picker and Live Update. */
export function canChooseNotificationStyle(lock: LockscreenState): boolean {
  return lock.canPost !== null && lock.notificationStyle !== undefined;
}

export function liveUpdateHint(lock: LockscreenState, strings: LiveStatusSettingsStrings): string {
  if (lock.canPost === null) return strings.liveUpdateUnsupported;
  if (lock.notificationStyle === "picker") return strings.liveUpdateDisabledByPicker;
  if (!lock.canPost) return strings.liveUpdateOff;
  return lock.promotedNow ? strings.liveUpdateShowing : strings.liveUpdateAllowed;
}
