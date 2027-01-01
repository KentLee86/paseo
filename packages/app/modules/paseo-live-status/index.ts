import { requireOptionalNativeModule, type EventSubscription } from "expo-modules-core";

/** Headless JS task the native service keeps open while the screen is on. Same value as `JsKeepAlive.TASK_KEY`. */
export const KEEP_ALIVE_TASK = "PaseoLiveStatusKeepAlive";
/** Headless task native starts when a host's push went stale with the screen off (JsOneShot.TASK_KEY). */
export const ONE_SHOT_SYNC_TASK = "PaseoLiveStatusSync";

export interface LiveStatusSyncTaskData {
  reason: "watch" | "debug";
  serverIds: string[];
}

export type OverlayStashStyle = "peek" | "handle";
/** Which changes slide a stashed window out for a moment: any, decisions and finishes, or none. */
export type OverlayReveal = "all" | "important" | "off";

/** Stored in the native `paseo_live_status` preferences so boot and sticky restarts can read them without JS. */
export interface LiveStatusConfig {
  enabled: boolean;
  overlay: boolean;
  showInApp: boolean;
  startOnBoot: boolean;
  /** Floating window opacity in percent, 20 to 100. */
  overlayOpacity: number;
  /** Appearance while stashed at a screen edge. */
  overlayStashStyle: OverlayStashStyle;
  overlayReveal: OverlayReveal;
  /** How long a stashed window stays out after a change, 1 to 60 seconds. */
  overlayRevealSeconds: number;
}

export interface LiveStatusStatus extends LiveStatusConfig {
  canDrawOverlays: boolean;
  notificationsEnabled: boolean;
  ignoringBatteryOptimizations: boolean;
  serviceRunning: boolean;
  /** The build registers the test-only `sh.paseo.livestatus.DEBUG` receiver. */
  testInject: boolean;
}

export type LiveStatusWakeReason = "screen_on" | "user_present" | "network" | "service_start";

export interface LiveStatusWakeEvent {
  reason: LiveStatusWakeReason;
}

export type LockscreenDetail = "full" | "counts";
export type LockscreenPromote = "active" | "decision" | "off";
export type LockscreenNotificationStyle = "picker" | "live_update";
export type LockscreenPrefKey = "lockDetail" | "promote" | "notificationStyle";
export type LockscreenSettingsTarget = "promotion" | "channel" | "app";

export interface LockscreenState {
  sdkInt: number;
  posted: boolean;
  /** Null below API 36, where promoted (Live Update) notifications do not exist. */
  canPost: boolean | null;
  promotedNow: boolean;
  notificationsEnabled: boolean;
  /** 0 means the user turned the channel off. Null when the channel does not exist yet. */
  channelImportance: number | null;
  widgetCount: number;
  pinSupported: boolean;
  lockDetail: LockscreenDetail;
  promote: LockscreenPromote;
  notificationStyle?: LockscreenNotificationStyle;
  postedStyle?: LockscreenNotificationStyle | null;
  postedExpandable?: boolean;
  postedRowCount?: number;
}

/** What `setPushConfig` stores: the ntfy topic a host's publisher plugin handed out (rollout plan 2.3). */
export interface LiveStatusPushConfigInput {
  url: string;
  topic: string;
  /** The topic's read token. Native keeps it and never hands it back. */
  token: string | null;
  keepaliveMs: number;
  /** serverId of the host whose `push-config` RPC answered. */
  source: string;
  rev: string;
}

/** Native `ChannelState` name. */
export type LiveStatusPushState = "OFF" | "CONNECTING" | "OPEN" | "BACKOFF" | "PAUSED" | "AUTH";

export interface LiveStatusPushConfigState {
  url: string;
  topic: string;
  hasToken: boolean;
  keepaliveMs: number;
  /** Empty when the config came from somewhere other than a host (the test receiver). */
  source: string;
  rev: string;
  state: LiveStatusPushState;
}

export interface LiveStatusPowerSaveEvent {
  on: boolean;
}

export interface LiveStatusEvents {
  onWake(event: LiveStatusWakeEvent): void;
  onPowerSave(event: LiveStatusPowerSaveEvent): void;
}

export interface LiveStatusNative {
  addListener<EventName extends keyof LiveStatusEvents>(
    eventName: EventName,
    listener: LiveStatusEvents[EventName],
  ): EventSubscription;
  /** The phone's power saving mode; `onPowerSave` reports later changes. */
  isPowerSaveMode(): boolean;
  getStatus(): LiveStatusStatus;
  setConfig(patch: Partial<LiveStatusConfig>): LiveStatusStatus;
  /** Returns whether the stored snapshot changed. */
  setSnapshot(json: string): boolean;
  /** The keep-alive task is registered; native may start it from now on. */
  jsReady(): void;
  openOverlayPermissionSettings(): void;
  openAppDetailsSettings(): void;
  openNotificationSettings(): void;
  requestIgnoreBatteryOptimizations(): void;
  /** Null while the React context is not attached. */
  getLockscreenState(): LockscreenState | null;
  setLockscreenPref(key: LockscreenPrefKey, value: string): void;
  requestPinStatusWidget(): boolean;
  openLockscreenSettings(target: LockscreenSettingsTarget): void;
  /** Returns an error code, or null once stored. The service applies it if it runs. */
  setPushConfig(config: LiveStatusPushConfigInput): string | null;
  /** Null when no push config is stored. Never includes the token. */
  getPushConfig(): LiveStatusPushConfigState | null;
  clearPushConfig(): void;
}

/** Null on web, iOS and Android builds without the module; every caller treats that as "feature absent". */
export const liveStatusNative = requireOptionalNativeModule<LiveStatusNative>("PaseoLiveStatus");
