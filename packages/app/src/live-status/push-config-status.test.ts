import { describe, expect, it } from "vitest";
import type {
  LiveStatusPushConfigState,
  LockscreenState,
} from "../../modules/paseo-live-status";
import {
  canChooseNotificationStyle,
  liveUpdateHint,
  pushConfigHint,
} from "./push-config-status";
import { liveStatusCopyFor } from "./strings";

const ko = liveStatusCopyFor("ko").settings;
const en = liveStatusCopyFor("en").settings;

function config(overrides: Partial<LiveStatusPushConfigState> = {}): LiveStatusPushConfigState {
  return {
    url: "https://push.example.test",
    topic: "fake-topic",
    hasToken: true,
    keepaliveMs: 45_000,
    source: "srv_a",
    rev: "0123456789ab",
    state: "OPEN",
    ...overrides,
  };
}

describe("pushConfigHint", () => {
  it.each([
    [config(), "연결됨 · desk"],
    [config({ state: "AUTH" }), "인증 오류 · desk"],
    [config({ state: "BACKOFF" }), "연결 중 · desk"],
    [config({ state: "CONNECTING" }), "연결 중 · desk"],
    [config({ state: "OFF" }), "꺼짐 · desk"],
    [null, "꺼짐"],
  ])("describes %j", (value, hint) => {
    expect(pushConfigHint(value, (id) => (id === "srv_a" ? "desk" : null), ko)).toBe(hint);
  });

  it("names the source by its server id when the host is gone, and leaves out an empty source", () => {
    expect(pushConfigHint(config(), () => null, ko)).toBe("연결됨 · srv_a");
    expect(pushConfigHint(config({ source: "" }), () => null, ko)).toBe("연결됨");
  });
});

function lockState(overrides: Partial<LockscreenState> = {}): LockscreenState {
  return {
    sdkInt: 36,
    posted: true,
    canPost: true,
    promotedNow: false,
    notificationsEnabled: true,
    channelImportance: 3,
    widgetCount: 0,
    pinSupported: true,
    lockDetail: "full",
    promote: "active",
    notificationStyle: "picker",
    ...overrides,
  };
}

describe("notificationStyle settings helpers", () => {
  it("exposes the notification style selector only on API 36+ with native support", () => {
    expect(canChooseNotificationStyle(lockState())).toBe(true);
    expect(canChooseNotificationStyle(lockState({ sdkInt: 34, canPost: null }))).toBe(false);
    expect(canChooseNotificationStyle(lockState({ notificationStyle: undefined }))).toBe(false);
  });

  it("explains Live Update status for picker vs live_update modes in KO and EN", () => {
    expect(liveUpdateHint(lockState({ sdkInt: 34, canPost: null }), ko)).toBe(
      ko.liveUpdateUnsupported,
    );
    expect(liveUpdateHint(lockState({ notificationStyle: "picker" }), ko)).toBe(
      "'접기 · 작업자 선택' 사용 중에는 비활성",
    );
    expect(liveUpdateHint(lockState({ notificationStyle: "picker" }), en)).toBe(
      "Inactive while 'Collapsible · agent picker' is selected",
    );
    expect(
      liveUpdateHint(lockState({ notificationStyle: "live_update", canPost: false }), ko),
    ).toBe(ko.liveUpdateOff);
    expect(
      liveUpdateHint(
        lockState({ notificationStyle: "live_update", canPost: true, promotedNow: false }),
        ko,
      ),
    ).toBe(ko.liveUpdateAllowed);
    expect(
      liveUpdateHint(
        lockState({ notificationStyle: "live_update", canPost: true, promotedNow: true }),
        ko,
      ),
    ).toBe(ko.liveUpdateShowing);
  });
});
