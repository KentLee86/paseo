import { describe, expect, it } from "vitest";
import { isHostLiveForSnapshot, type HostLiveFields } from "./host-online";

function host(input: Partial<HostLiveFields>): HostLiveFields {
  return {
    connectionStatus: "online",
    hasEverLoadedAgentDirectory: true,
    agentDirectoryStatus: "ready",
    ...input,
  };
}

describe("isHostLiveForSnapshot", () => {
  it("counts a connected host whose agents have loaded", () => {
    expect(isHostLiveForSnapshot(host({}))).toBe(true);
  });

  // Connected before the first agent list arrived: an empty snapshot would read as "nothing to do".
  it("does not count a connected host still loading its first agent list", () => {
    expect(
      isHostLiveForSnapshot(
        host({ hasEverLoadedAgentDirectory: false, agentDirectoryStatus: "initial_loading" }),
      ),
    ).toBe(false);
    expect(
      isHostLiveForSnapshot(
        host({ hasEverLoadedAgentDirectory: false, agentDirectoryStatus: "idle" }),
      ),
    ).toBe(false);
  });

  it("does not count a host that loaded only its cache while offline and is loading for real", () => {
    expect(isHostLiveForSnapshot(host({ agentDirectoryStatus: "initial_loading" }))).toBe(false);
  });

  it("keeps counting a host that refreshes an agent list it already has", () => {
    expect(isHostLiveForSnapshot(host({ agentDirectoryStatus: "revalidating" }))).toBe(true);
  });

  it("does not count a host that is not connected", () => {
    expect(isHostLiveForSnapshot(host({ connectionStatus: "connecting" }))).toBe(false);
    expect(isHostLiveForSnapshot(null)).toBe(false);
  });
});
