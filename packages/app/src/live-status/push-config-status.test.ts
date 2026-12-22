import { describe, expect, it } from "vitest";
import type { LiveStatusPushConfigState } from "../../modules/paseo-live-status";
import { pushConfigHint } from "./push-config-status";
import { liveStatusCopyFor } from "./strings";

const ko = liveStatusCopyFor("ko").settings;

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
