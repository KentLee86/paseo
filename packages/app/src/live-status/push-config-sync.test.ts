import { describe, expect, it } from "vitest";
import type {
  LiveStatusPushConfigInput,
  LiveStatusPushConfigState,
} from "../../modules/paseo-live-status";
import { createPushConfigSync, type PushConfigSyncDeps } from "./push-config-sync";

const READ_TOKEN = "fake-read-secret";

function reply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    rev: "0123456789ab",
    url: "https://push.example.test",
    topic: "fake-topic",
    token: READ_TOKEN,
    keepaliveMs: 45_000,
    ...overrides,
  };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function setup(hostIds: string[] = ["A", "B"]) {
  const online = new Set<string>();
  const listeners = new Set<() => void>();
  const calls: { serverId: string; pluginId: string; method: string; input: unknown }[] = [];
  const answers = new Map<string, () => Promise<unknown>>();
  const writes: LiveStatusPushConfigInput[] = [];
  const logs: Record<string, unknown>[] = [];
  let stored: LiveStatusPushConfigState | null = null;
  let hosts = hostIds;

  const deps: PushConfigSyncDeps = {
    listHosts: () => hosts.map((serverId) => ({ serverId })),
    isOnline: (serverId) => online.has(serverId),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getClient: (serverId) => ({
      invokePluginRpc: (pluginId, method, input) => {
        calls.push({ serverId, pluginId, method, input });
        return (answers.get(serverId) ?? (async () => reply()))();
      },
    }),
    native: {
      getPushConfig: () => stored,
      setPushConfig: (config) => {
        writes.push(config);
        stored = {
          url: config.url,
          topic: config.topic,
          hasToken: config.token !== null,
          keepaliveMs: config.keepaliveMs,
          source: config.source,
          rev: config.rev,
          state: "CONNECTING",
        };
        return null;
      },
    },
    log: (event) => logs.push(event),
  };

  function emit(): void {
    for (const listener of listeners) listener();
  }

  return {
    deps,
    calls,
    writes,
    logs,
    answers,
    listeners,
    store(next: Partial<LiveStatusPushConfigState> | null) {
      stored = next
        ? {
            url: "https://push.example.test",
            topic: "fake-topic",
            hasToken: true,
            keepaliveMs: 45_000,
            source: "",
            rev: "",
            state: "OPEN",
            ...next,
          }
        : null;
    },
    setHosts(next: string[]) {
      hosts = next;
      emit();
    },
    setOnline(serverId: string, value: boolean) {
      if (value) online.add(serverId);
      else online.delete(serverId);
      emit();
    },
    emit,
  };
}

describe("createPushConfigSync", () => {
  it("asks each host once per time it comes online and stores what it answers", async () => {
    const { deps, calls, writes, setOnline, emit } = setup();
    const sync = createPushConfigSync(deps);
    expect(calls).toEqual([]);

    setOnline("A", true);
    emit();
    emit();
    await flush();
    expect(calls).toEqual([
      { serverId: "A", pluginId: "live-status-publisher", method: "push-config", input: null },
    ]);
    expect(writes).toEqual([
      {
        url: "https://push.example.test",
        topic: "fake-topic",
        token: READ_TOKEN,
        keepaliveMs: 45_000,
        source: "A",
        rev: "0123456789ab",
      },
    ]);

    setOnline("A", false);
    setOnline("A", true);
    await flush();
    expect(calls).toHaveLength(2);
    // Same source and rev: nothing to write.
    expect(writes).toHaveLength(1);
    sync.dispose();
  });

  it("asks a host that is already online when it starts", async () => {
    const { deps, calls, setOnline } = setup();
    setOnline("A", true);
    createPushConfigSync(deps);
    await flush();
    expect(calls.map((call) => call.serverId)).toEqual(["A"]);
  });

  it("writes again when the host's rev changes", async () => {
    const { deps, writes, answers, setOnline, store } = setup();
    store({ source: "A", rev: "0123456789ab" });
    answers.set("A", async () => reply({ rev: "ffffffffffff", token: "fake-rotated" }));
    createPushConfigSync(deps);
    setOnline("A", true);
    await flush();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ rev: "ffffffffffff", token: "fake-rotated", source: "A" });
  });

  it("leaves a config another host set alone", async () => {
    const { deps, writes, logs, setOnline, store } = setup();
    store({ source: "A", rev: "0123456789ab" });
    createPushConfigSync(deps);
    setOnline("B", true);
    await flush();
    expect(writes).toEqual([]);
    expect(logs).toContainEqual(
      expect.objectContaining({ ev: "push-config-other-source", serverId: "B", source: "A" }),
    );
  });

  it("takes over a config with no source", async () => {
    const { deps, writes, setOnline, store } = setup();
    store({ source: "", rev: "" });
    createPushConfigSync(deps);
    setOnline("B", true);
    await flush();
    expect(writes.map((write) => write.source)).toEqual(["B"]);
  });

  it.each([
    ["Unknown RPC method: push-config"],
    ["Plugin live-status-publisher is not running"],
    ["not-configured"],
  ])("does not ask again after %j until the host comes back", async (message) => {
    const { deps, calls, writes, logs, answers, setOnline, emit } = setup();
    answers.set("A", async () => {
      throw new Error(message);
    });
    createPushConfigSync(deps);
    setOnline("A", true);
    await flush();
    emit();
    await flush();
    expect(calls).toHaveLength(1);
    expect(writes).toEqual([]);
    expect(logs).toContainEqual(
      expect.objectContaining({ ev: "push-config-error", serverId: "A" }),
    );
  });

  it("refuses a reply that does not match the contract and never logs the token", async () => {
    const { deps, writes, logs, answers, setOnline } = setup();
    answers.set("A", async () => reply({ publishToken: "fake-publish-secret" }));
    createPushConfigSync(deps);
    setOnline("A", true);
    await flush();
    expect(writes).toEqual([]);
    expect(logs).toContainEqual(expect.objectContaining({ ev: "push-config-invalid" }));
    expect(JSON.stringify(logs)).not.toContain("secret");
  });

  it("never clears a stored config, and stops listening on dispose", async () => {
    const { deps, writes, listeners, setOnline, setHosts, store } = setup();
    store({ source: "A", rev: "0123456789ab" });
    const sync = createPushConfigSync(deps);
    setHosts([]);
    setOnline("A", false);
    await flush();
    expect(writes).toEqual([]);
    sync.dispose();
    expect(listeners.size).toBe(0);
  });
});
