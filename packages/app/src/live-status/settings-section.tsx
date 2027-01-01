import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppState } from "react-native";
import {
  liveStatusNative,
  type LiveStatusConfig,
  type LiveStatusNative,
  type LiveStatusPushConfigState,
  type LiveStatusStatus,
  type LockscreenNotificationStyle,
  type LockscreenState,
  type OverlayReveal,
  type OverlayStashStyle,
} from "../../modules/paseo-live-status";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@/components/settings";
import { SteppedSlider } from "@/components/ui/stepped-slider";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { setLiveStatusActive } from "./index";
import { askNotificationPermission } from "./notification-permission";
import { canChooseNotificationStyle, liveUpdateHint, pushConfigHint } from "./push-config-status";
import { liveStatusCopyFor, type LiveStatusSettingsStrings } from "./strings";

const OPACITY_OPTIONS = [20, 30, 40, 50, 60, 70, 80, 90, 100].map((percent) => ({
  value: String(percent),
  label: `${percent}%`,
  testID: `live-status-opacity-${percent}`,
}));

const REVEAL_SECONDS = [2, 3, 5, 7, 10, 15, 20, 30];

interface NativeState {
  status: LiveStatusStatus;
  lock: LockscreenState | null;
  /** Undefined on builds without the push config functions. */
  push: LiveStatusPushConfigState | null | undefined;
}

function readNativeState(native: LiveStatusNative): NativeState {
  return {
    status: native.getStatus(),
    lock: native.getLockscreenState(),
    push: typeof native.getPushConfig === "function" ? native.getPushConfig() : undefined,
  };
}

function hostLabel(serverId: string): string | null {
  return (
    getHostRuntimeStore()
      .getHosts()
      .find((host) => host.serverId === serverId)?.label ?? null
  );
}

function lockNotificationHint(lock: LockscreenState, strings: LiveStatusSettingsStrings): string {
  const channelOn = lock.channelImportance !== 0;
  return lock.notificationsEnabled && channelOn
    ? strings.lockNotificationOn
    : strings.lockNotificationOff;
}

/** Settings for the live status overlay and lock screen surfaces. Android builds with the module only. */
export function LiveStatusSection({ native }: { native: LiveStatusNative }) {
  const { i18n } = useTranslation();
  const strings = liveStatusCopyFor(i18n.resolvedLanguage ?? i18n.language).settings;
  const [state, setState] = useState(() => readNativeState(native));
  const [notificationError, setNotificationError] = useState<string | null>(null);

  const refresh = useCallback(() => setState(readNativeState(native)), [native]);

  // Permissions are granted in system settings; re-read when the user comes back.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  const applyConfig = useCallback(
    (patch: Partial<LiveStatusConfig>) => {
      const status = native.setConfig(patch);
      setState((current) => ({ ...current, status }));
    },
    [native],
  );

  const setEnabled = useCallback(
    (enabled: boolean) => {
      applyConfig({ enabled });
      setLiveStatusActive(enabled);
    },
    [applyConfig],
  );
  const setOverlay = useCallback((overlay: boolean) => applyConfig({ overlay }), [applyConfig]);
  const setShowInApp = useCallback(
    (showInApp: boolean) => applyConfig({ showInApp }),
    [applyConfig],
  );
  const setOverlayOpacity = useCallback(
    (percent: string) => applyConfig({ overlayOpacity: Number(percent) }),
    [applyConfig],
  );
  const setOverlayStashStyle = useCallback(
    (overlayStashStyle: OverlayStashStyle) => applyConfig({ overlayStashStyle }),
    [applyConfig],
  );
  const stashStyleOptions: readonly { value: OverlayStashStyle; label: string }[] = [
    { value: "peek", label: strings.overlayStashStylePeek },
    { value: "handle", label: strings.overlayStashStyleHandle },
  ];
  const setOverlayReveal = useCallback(
    (overlayReveal: OverlayReveal) => applyConfig({ overlayReveal }),
    [applyConfig],
  );
  const setOverlayRevealSeconds = useCallback(
    (seconds: string) => applyConfig({ overlayRevealSeconds: Number(seconds) }),
    [applyConfig],
  );
  const revealOptions: readonly { value: OverlayReveal; label: string }[] = [
    { value: "all", label: strings.overlayRevealAll },
    { value: "important", label: strings.overlayRevealImportant },
    { value: "off", label: strings.overlayRevealOff },
  ];
  const revealSecondsOptions = REVEAL_SECONDS.map((seconds) => ({
    value: String(seconds),
    label: strings.overlayRevealSeconds(seconds),
    testID: `live-status-reveal-seconds-${seconds}`,
  }));
  const setStartOnBoot = useCallback(
    (startOnBoot: boolean) => applyConfig({ startOnBoot }),
    [applyConfig],
  );

  const openOverlayPermission = useCallback(() => native.openOverlayPermissionSettings(), [native]);
  const openAppDetails = useCallback(() => native.openAppDetailsSettings(), [native]);
  const requestBatteryExemption = useCallback(
    () => native.requestIgnoreBatteryOptimizations(),
    [native],
  );

  const requestNotifications = useCallback(() => {
    setNotificationError(null);
    void askNotificationPermission(native).then(refresh, (error: unknown) => {
      if (!(error instanceof Error)) throw error;
      setNotificationError(strings.actionFailed);
    });
  }, [native, refresh, strings.actionFailed]);

  const setLockDetail = useCallback(
    (full: boolean) => {
      native.setLockscreenPref("lockDetail", full ? "full" : "counts");
      refresh();
    },
    [native, refresh],
  );
  const setNotificationStyle = useCallback(
    (style: LockscreenNotificationStyle) => {
      native.setLockscreenPref("notificationStyle", style);
      refresh();
    },
    [native, refresh],
  );
  const pinWidget = useCallback(() => {
    native.requestPinStatusWidget();
  }, [native]);
  const clearPush = useCallback(() => {
    native.clearPushConfig();
    refresh();
  }, [native, refresh]);

  const { status, lock, push } = state;
  const overlayAvailable = status.enabled && status.overlay;
  const needsOverlayPermission = overlayAvailable && !status.canDrawOverlays;
  const needsNotificationPermission = status.enabled && !status.notificationsEnabled;
  const suggestsBatteryExemption = status.enabled && !status.ignoringBatteryOptimizations;

  return (
    <>
      <SettingsSection title={strings.sectionTitle} testID="live-status-section">
        <SettingsCard testID="live-status-card">
          <SettingsSwitch
            label={strings.enabledLabel}
            hint={strings.enabledHint}
            value={status.enabled}
            onValueChange={setEnabled}
            testID="live-status-enabled-row"
          />
          <SettingsSwitch
            label={strings.overlayLabel}
            hint={strings.overlayHint}
            value={status.overlay}
            onValueChange={setOverlay}
            disabled={!status.enabled}
            testID="live-status-overlay-row"
          />
          {needsOverlayPermission ? (
            <SettingsAction
              label={strings.overlayPermissionLabel}
              hint={strings.overlayPermissionHint}
              actionLabel={strings.overlayPermissionAction}
              onPress={openOverlayPermission}
              testID="live-status-overlay-permission-row"
            />
          ) : null}
          {needsOverlayPermission ? (
            <SettingsAction
              label={strings.appDetailsLabel}
              actionLabel={strings.appDetailsAction}
              onPress={openAppDetails}
              testID="live-status-app-details-row"
            />
          ) : null}
          {needsNotificationPermission ? (
            <SettingsAction
              label={strings.notificationPermissionLabel}
              hint={strings.notificationPermissionHint}
              error={notificationError}
              actionLabel={strings.notificationPermissionAction}
              onPress={requestNotifications}
              testID="live-status-notification-permission-row"
            />
          ) : null}
          {suggestsBatteryExemption ? (
            <SettingsAction
              label={strings.batteryLabel}
              hint={strings.batteryHint}
              actionLabel={strings.batteryAction}
              onPress={requestBatteryExemption}
              testID="live-status-battery-row"
            />
          ) : null}
          <SettingsRow
            label={strings.overlayOpacityLabel}
            hint={`${status.overlayOpacity}%`}
            controlLayout="fill"
            testID="live-status-opacity-row"
          >
            <SteppedSlider
              options={OPACITY_OPTIONS}
              value={String(status.overlayOpacity)}
              onValueChange={setOverlayOpacity}
              disabled={!overlayAvailable}
              accessibilityLabel={strings.overlayOpacityLabel}
              testID="live-status-opacity-slider"
            />
          </SettingsRow>
          <SettingsSelect
            label={strings.overlayStashStyleLabel}
            hint={strings.overlayStashStyleHint}
            value={status.overlayStashStyle}
            options={stashStyleOptions}
            onValueChange={setOverlayStashStyle}
            disabled={!overlayAvailable}
            testID="live-status-stash-style-row"
          />
          <SettingsSelect
            label={strings.overlayRevealLabel}
            hint={strings.overlayRevealHint}
            value={status.overlayReveal}
            options={revealOptions}
            onValueChange={setOverlayReveal}
            disabled={!overlayAvailable}
            testID="live-status-reveal-row"
          />
          <SettingsRow
            label={strings.overlayRevealSecondsLabel}
            hint={strings.overlayRevealSeconds(status.overlayRevealSeconds)}
            controlLayout="fill"
            testID="live-status-reveal-seconds-row"
          >
            <SteppedSlider
              options={revealSecondsOptions}
              value={String(status.overlayRevealSeconds)}
              onValueChange={setOverlayRevealSeconds}
              disabled={!overlayAvailable || status.overlayReveal === "off"}
              accessibilityLabel={strings.overlayRevealSecondsLabel}
              testID="live-status-reveal-seconds-slider"
            />
          </SettingsRow>
          <SettingsSwitch
            label={strings.showInAppLabel}
            value={status.showInApp}
            onValueChange={setShowInApp}
            disabled={!overlayAvailable}
            testID="live-status-show-in-app-row"
          />
          <SettingsSwitch
            label={strings.startOnBootLabel}
            value={status.startOnBoot}
            onValueChange={setStartOnBoot}
            disabled={!status.enabled}
            testID="live-status-start-on-boot-row"
          />
          {push ? (
            <SettingsAction
              label={strings.pushLabel}
              hint={pushConfigHint(push, hostLabel, strings)}
              actionLabel={strings.pushClear}
              onPress={clearPush}
              testID="live-status-push-row"
            />
          ) : null}
          {push === null ? (
            <SettingsRow
              label={strings.pushLabel}
              hint={pushConfigHint(null, hostLabel, strings)}
              testID="live-status-push-row"
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
      {lock ? (
        <LockscreenRows
          native={native}
          lock={lock}
          strings={strings}
          onLockDetail={setLockDetail}
          onNotificationStyle={setNotificationStyle}
          onPinWidget={pinWidget}
        />
      ) : null}
    </>
  );
}

function LockscreenRows({
  native,
  lock,
  strings,
  onLockDetail,
  onNotificationStyle,
  onPinWidget,
}: {
  native: LiveStatusNative;
  lock: LockscreenState;
  strings: LiveStatusSettingsStrings;
  onLockDetail(full: boolean): void;
  onNotificationStyle(style: LockscreenNotificationStyle): void;
  onPinWidget(): void;
}) {
  const openChannel = useCallback(() => native.openLockscreenSettings("channel"), [native]);
  const openPromotion = useCallback(() => native.openLockscreenSettings("promotion"), [native]);
  const notificationStyleOptions: readonly {
    value: LockscreenNotificationStyle;
    label: string;
  }[] = [
    { value: "picker", label: strings.notificationStylePicker },
    { value: "live_update", label: strings.notificationStyleLiveUpdate },
  ];
  return (
    <SettingsSection title={strings.lockscreenTitle} testID="live-status-lockscreen-section">
      <SettingsCard testID="live-status-lockscreen-card">
        <SettingsAction
          label={strings.lockNotificationLabel}
          hint={lockNotificationHint(lock, strings)}
          actionLabel={strings.lockNotificationAction}
          onPress={openChannel}
          testID="live-status-lock-notification-row"
        />
        {canChooseNotificationStyle(lock) ? (
          <SettingsSelect
            label={strings.notificationStyleLabel}
            hint={strings.notificationStyleHint}
            value={lock.notificationStyle}
            options={notificationStyleOptions}
            onValueChange={onNotificationStyle}
            testID="live-status-notification-style-row"
          />
        ) : null}
        <SettingsAction
          label={strings.liveUpdateLabel}
          hint={liveUpdateHint(lock, strings)}
          actionLabel={strings.liveUpdateAction}
          onPress={openPromotion}
          testID="live-status-live-update-row"
        />
        <SettingsSwitch
          label={strings.lockDetailLabel}
          hint={strings.lockDetailHint}
          value={lock.lockDetail === "full"}
          onValueChange={onLockDetail}
          testID="live-status-lock-detail-row"
        />
        {lock.pinSupported ? (
          <SettingsAction
            label={strings.widgetLabel}
            hint={strings.widgetCount(lock.widgetCount)}
            actionLabel={strings.widgetAction}
            onPress={onPinWidget}
            testID="live-status-widget-row"
          />
        ) : null}
        <SettingsRow
          label={strings.galaxyGuideLabel}
          hint={strings.galaxyGuide}
          testID="live-status-galaxy-guide-row"
        />
      </SettingsCard>
    </SettingsSection>
  );
}

/** Settings screen mount point. Renders nothing on web, iOS and builds without the module. */
export function LiveStatusSettings() {
  return liveStatusNative ? <LiveStatusSection native={liveStatusNative} /> : null;
}
