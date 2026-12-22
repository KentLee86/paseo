import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore, type Agent } from "@/stores/session-store";
import {
  createLiveStatusProducer,
  FRESHNESS_TICK_MS,
  type LiveStatusProducer,
  type ProducerHost,
  type ProducerHostRuntime,
  type ProducerNative,
} from "./producer";
import type { StatusSnapshot } from "./summary";
import { liveStatusCopyFor } from "./strings";

const SERVER_A = "live-status-producer-a";
const SERVER_B = "live-status-producer-b";

function agent(id: string, input: Partial<Agent> = {}): Agent {
  return {
    serverId: SERVER_A,
    id,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date("2026-12-21T10:00:00.000Z"),
    updatedAt: new Date("2026-12-21T11:00:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-12-21T11:00:00.000Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: `Chat ${id}`,
    cwd: "/repo",
    model: null,
    requiresAttention: true,
    attentionReason: "finished",
    attentionTimestamp: new Date("2026-12-21T11:30:00.000Z"),
    parentAgentId: null,
    labels: {},
    ...input,
  };
}

class FakeRuntime implements ProducerHostRuntime {
  hosts: ProducerHost[] = [];
  online = new Set<string>();
  held = new Map<string, number>();
  ensureCalls: { verify: boolean }[] = [];
  boots = 0;
  loaded = true;
  private all = new Set<() => void>();
  private hostList = new Set<() => void>();

  getHosts(): readonly ProducerHost[] {
    return this.hosts;
  }
  isOnline(serverId: string): boolean {
    return this.online.has(serverId);
  }
  subscribeAll(listener: () => void): () => void {
    this.all.add(listener);
    return () => this.all.delete(listener);
  }
  subscribeHostList(listener: () => void): () => void {
    this.hostList.add(listener);
    return () => this.hostList.delete(listener);
  }
  acquireDirectoryDemand(serverId: string): () => void {
    this.held.set(serverId, (this.held.get(serverId) ?? 0) + 1);
    return () => this.held.set(serverId, (this.held.get(serverId) ?? 0) - 1);
  }
  ensureConnectedAll(options: { verify: boolean }): void {
    this.ensureCalls.push(options);
  }
  boot(): void {
    this.boots += 1;
  }
  isHostRegistryLoaded(): boolean {
    return this.loaded;
  }
  loadRegistry(hosts: ProducerHost[]): void {
    this.loaded = true;
    this.setHosts(hosts);
  }
  setHosts(hosts: ProducerHost[]): void {
    this.hosts = hosts;
    for (const listener of this.hostList) listener();
  }
  setOnline(serverId: string, online: boolean): void {
    if (online) this.online.add(serverId);
    else this.online.delete(serverId);
    for (const listener of this.all) listener();
  }
  listenerCount(): number {
    return this.all.size + this.hostList.size;
  }
}

class FakeNative implements ProducerNative {
  sent: StatusSnapshot[] = [];
  private wake = new Set<() => void>();

  setSnapshot(json: string): boolean {
    this.sent.push(JSON.parse(json));
    return true;
  }
  onWake(listener: () => void): () => void {
    this.wake.add(listener);
    return () => this.wake.delete(listener);
  }
  emitWake(): void {
    for (const listener of this.wake) listener();
  }
  wakeListenerCount(): number {
    return this.wake.size;
  }
}

function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => undefined);
}

describe("createLiveStatusProducer", () => {
  let runtime: FakeRuntime;
  let native: FakeNative;
  let producer: LiveStatusProducer;

  beforeEach(() => {
    vi.useFakeTimers();
    const store = useSessionStore.getState();
    store.initializeSession(SERVER_A, null);
    store.initializeSession(SERVER_B, null);
    runtime = new FakeRuntime();
    runtime.hosts = [{ serverId: SERVER_A, label: "desk" }];
    runtime.online.add(SERVER_A);
    native = new FakeNative();
    producer = createLiveStatusProducer({
      runtime,
      sessions: {
        getSessions: () => useSessionStore.getState().sessions,
        subscribeSessions: (listener) =>
          useSessionStore.subscribe((state) => state.sessions, listener),
      },
      native,
      strings: () => liveStatusCopyFor("en").summary,
      now: () => Date.parse("2026-12-21T12:00:00.000Z"),
    });
  });

  afterEach(() => {
    producer.dispose();
    const store = useSessionStore.getState();
    store.clearSession(SERVER_A);
    store.clearSession(SERVER_B);
    vi.useRealTimers();
  });

  it("holds directory demand on every host only while active and sends on activation", () => {
    expect(runtime.held.get(SERVER_A)).toBeUndefined();
    expect(native.sent).toHaveLength(0);

    producer.setActive(true);
    expect(runtime.held.get(SERVER_A)).toBe(1);
    expect(native.sent).toHaveLength(1);
    expect(native.sent[0]).toMatchObject({
      v: 1,
      hosts: { total: 1, online: 1 },
      hostList: [
        {
          serverId: SERVER_A,
          label: "desk",
          online: true,
          counts: { decision: 0, review: 0, running: 0 },
        },
      ],
    });

    producer.setActive(false);
    expect(runtime.held.get(SERVER_A)).toBe(0);
  });

  it("follows the host list for demand", () => {
    producer.setActive(true);
    runtime.setHosts([
      { serverId: SERVER_A, label: "desk" },
      { serverId: SERVER_B, label: "laptop" },
    ]);
    expect(runtime.held.get(SERVER_B)).toBe(1);

    runtime.setHosts([{ serverId: SERVER_B, label: "laptop" }]);
    expect(runtime.held.get(SERVER_A)).toBe(0);
    expect(runtime.held.get(SERVER_B)).toBe(1);
  });

  it("merges a burst of agent changes into one snapshot on the next microtask", async () => {
    producer.setActive(true);
    const store = useSessionStore.getState();
    store.setAgents(SERVER_A, new Map([["a", agent("a")]]));
    store.setAgents(SERVER_A, (prev) => new Map(prev).set("b", agent("b")));
    expect(native.sent).toHaveLength(1);

    await flushMicrotasks();
    expect(native.sent).toHaveLength(2);
    expect(native.sent[1]?.counts).toEqual({ decision: 0, review: 2, running: 0 });
    expect(native.sent[1]?.items.map((item) => item.host)).toEqual(["desk", "desk"]);
  });

  it("skips native when the content did not change", async () => {
    producer.setActive(true);
    useSessionStore.getState().setAgents(SERVER_A, new Map([["a", agent("a")]]));
    await flushMicrotasks();
    const sentBefore = native.sent.length;

    useSessionStore.getState().setAgents(SERVER_A, new Map([["a", agent("a")]]));
    await flushMicrotasks();
    expect(native.sent).toHaveLength(sentBefore);
  });

  it("ignores session updates that leave agents, workspaces and submissions alone", async () => {
    producer.setActive(true);
    useSessionStore.getState().setAgentStreamTail(SERVER_A, new Map([["a", []]]));
    await flushMicrotasks();
    expect(native.sent).toHaveLength(1);
  });

  it("reports connection changes through the online count", async () => {
    producer.setActive(true);
    runtime.setOnline(SERVER_A, false);
    await flushMicrotasks();
    expect(native.sent.at(-1)?.hosts).toEqual({ total: 1, online: 0 });
  });

  it("sends nothing while inactive", async () => {
    useSessionStore.getState().setAgents(SERVER_A, new Map([["a", agent("a")]]));
    runtime.setOnline(SERVER_A, false);
    native.emitWake();
    vi.advanceTimersByTime(FRESHNESS_TICK_MS);
    await flushMicrotasks();
    expect(native.sent).toHaveLength(0);
    expect(runtime.ensureCalls).toHaveLength(0);
  });

  it("reconnects and resends on wake even when nothing changed", () => {
    producer.setActive(true);
    native.emitWake();
    expect(runtime.ensureCalls).toEqual([{ verify: true }]);
    expect(native.sent).toHaveLength(2);
  });

  it("boots the host runtime when it turns active and on wake", () => {
    native.emitWake();
    expect(runtime.boots).toBe(0);
    producer.setActive(true);
    expect(runtime.boots).toBe(1);
    native.emitWake();
    expect(runtime.boots).toBe(2);
  });

  // A cold JS start sends before the host registry has loaded: no hosts, which native shows as a
  // live, empty status.
  it("sends nothing until the host registry has loaded", async () => {
    runtime.loaded = false;
    runtime.hosts = [];
    producer.setActive(true);
    native.emitWake();
    producer.syncNow();
    vi.advanceTimersByTime(FRESHNESS_TICK_MS);
    await flushMicrotasks();
    expect(native.sent).toHaveLength(0);

    runtime.loadRegistry([{ serverId: SERVER_A, label: "desk" }]);
    await flushMicrotasks();
    expect(native.sent).toHaveLength(1);
    expect(native.sent[0].hosts).toEqual({ total: 1, online: 1 });
  });

  // A cold start with push off: the registry loads before any host has connected and loaded its
  // agents. That snapshot would replace the counts native saved with 0/0/0 until the host loads.
  it("sends nothing until a host has been online, then reports it going offline", async () => {
    runtime.online.clear();
    useSessionStore.getState().setAgents(SERVER_A, new Map([["a", agent("a")]]));
    producer.setActive(true);
    native.emitWake();
    producer.syncNow();
    vi.advanceTimersByTime(FRESHNESS_TICK_MS);
    await flushMicrotasks();
    expect(native.sent).toHaveLength(0);

    runtime.setOnline(SERVER_A, true);
    await flushMicrotasks();
    expect(native.sent).toHaveLength(1);
    expect(native.sent[0].hosts).toEqual({ total: 1, online: 1 });

    runtime.setOnline(SERVER_A, false);
    await flushMicrotasks();
    expect(native.sent).toHaveLength(2);
    expect(native.sent[1].hosts).toEqual({ total: 1, online: 0 });
    expect(native.sent[1].counts).toEqual({ decision: 0, review: 1, running: 0 });
  });

  it("sends a registry with no hosts right away", async () => {
    runtime.loaded = false;
    runtime.hosts = [];
    runtime.online.clear();
    producer.setActive(true);
    runtime.loadRegistry([]);
    await flushMicrotasks();
    expect(native.sent).toHaveLength(1);
    expect(native.sent[0].hosts).toEqual({ total: 0, online: 0 });
  });

  it("resends on syncNow only while active", () => {
    producer.syncNow();
    expect(native.sent).toHaveLength(0);
    producer.setActive(true);
    producer.syncNow();
    expect(native.sent).toHaveLength(2);
    expect(runtime.ensureCalls).toHaveLength(0);
  });

  it("resends on the freshness tick", () => {
    producer.setActive(true);
    vi.advanceTimersByTime(FRESHNESS_TICK_MS);
    expect(native.sent).toHaveLength(2);
  });

  it("drops every subscription and demand on dispose", () => {
    producer.setActive(true);
    producer.dispose();
    expect(runtime.held.get(SERVER_A)).toBe(0);
    expect(runtime.listenerCount()).toBe(0);
    expect(native.wakeListenerCount()).toBe(0);
    vi.advanceTimersByTime(FRESHNESS_TICK_MS);
    expect(native.sent).toHaveLength(1);
  });
});
