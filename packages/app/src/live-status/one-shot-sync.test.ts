import { describe, expect, it } from "vitest";
import { runOneShotSync, type OneShotDeps, type OneShotResult } from "./one-shot-sync";

interface Timer {
  at: number;
  fn: () => void;
}

class FakeTimers {
  time = 0;
  private nextId = 1;
  private readonly timers = new Map<number, Timer>();

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { at: this.time + ms, fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") this.timers.delete(handle);
  }

  pending(): number {
    return this.timers.size;
  }

  advanceTo(target: number): void {
    for (;;) {
      let nextId: number | null = null;
      let next: Timer | null = null;
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && (next === null || timer.at < next.at)) {
          nextId = id;
          next = timer;
        }
      }
      if (nextId === null || next === null) break;
      this.timers.delete(nextId);
      this.time = next.at;
      next.fn();
    }
    this.time = target;
  }
}

class FakeHosts {
  readonly online = new Set<string>();
  readonly hostListeners = new Set<() => void>();
  readonly hostListListeners = new Set<() => void>();
  readonly sessionListeners = new Set<() => void>();
  ensureCalls: { verify: boolean }[] = [];
  boots = 0;

  constructor(
    public ids: string[],
    public loaded: boolean,
  ) {}

  /** The host registry finished loading from storage. */
  loadRegistry(ids: string[]): void {
    this.ids = ids;
    this.loaded = true;
    for (const listener of this.hostListListeners) listener();
  }

  setOnline(id: string): void {
    this.online.add(id);
    for (const listener of this.hostListeners) listener();
  }

  changeSessions(): void {
    for (const listener of this.sessionListeners) listener();
  }
}

function setup(ids: string[], config: { loaded?: boolean } = {}) {
  const timers = new FakeTimers();
  const hosts = new FakeHosts(ids, config.loaded ?? true);
  const syncs: number[] = [];
  const pings: number[] = [];
  const deps: OneShotDeps = {
    runtime: {
      getHosts: () => hosts.ids.map((serverId) => ({ serverId, label: serverId })),
      isOnline: (serverId) => hosts.online.has(serverId),
      subscribeAll: (listener) => {
        hosts.hostListeners.add(listener);
        return () => hosts.hostListeners.delete(listener);
      },
      subscribeHostList: (listener) => {
        hosts.hostListListeners.add(listener);
        return () => hosts.hostListListeners.delete(listener);
      },
      isHostRegistryLoaded: () => hosts.loaded,
      boot: () => {
        hosts.boots += 1;
      },
      ensureConnectedAll: (options) => {
        hosts.ensureCalls.push(options);
      },
    },
    subscribeSessions: (listener) => {
      hosts.sessionListeners.add(listener);
      return () => hosts.sessionListeners.delete(listener);
    },
    syncNow: () => syncs.push(timers.time),
    pingConnected: () => pings.push(timers.time),
    timers,
    now: () => timers.time,
  };
  return { timers, hosts, syncs, pings, deps };
}

function track(promise: Promise<OneShotResult>): { result: OneShotResult | null } {
  const box: { result: OneShotResult | null } = { result: null };
  void promise.then((result) => {
    box.result = result;
    return result;
  });
  return box;
}

describe("runOneShotSync", () => {
  it("syncs once after the hosts come online and sessions settle", async () => {
    const { timers, hosts, syncs, deps } = setup(["A"]);
    const done = runOneShotSync(deps);
    timers.advanceTo(300);
    hosts.setOnline("A");
    timers.advanceTo(400);
    hosts.changeSessions();
    timers.advanceTo(900);
    hosts.changeSessions();
    timers.advanceTo(2399);
    expect(syncs).toEqual([]);
    timers.advanceTo(5000);
    expect(syncs).toEqual([2400]);
    await expect(done).resolves.toEqual({ online: 1, total: 1, elapsedMs: 2400, timedOut: false });
    expect(timers.pending()).toBe(0);
    expect(hosts.hostListeners.size).toBe(0);
    expect(hosts.sessionListeners.size).toBe(0);
  });

  it("gives up waiting for an offline host and reports a timeout", async () => {
    const { timers, syncs, deps } = setup(["A"]);
    const done = track(runOneShotSync(deps));
    timers.advanceTo(11_499);
    await Promise.resolve();
    expect(done.result).toBeNull();
    timers.advanceTo(20_000);
    expect(syncs).toEqual([11_500]);
    await Promise.resolve();
    expect(done.result).toEqual({ online: 0, total: 1, elapsedMs: 11_500, timedOut: true });
  });

  it("waits only for the hosts it was asked about", async () => {
    const { timers, hosts, syncs, deps } = setup(["A", "B"]);
    const done = runOneShotSync(deps, { serverIds: ["A", "unknown"] });
    timers.advanceTo(300);
    hosts.setOnline("A");
    timers.advanceTo(5000);
    expect(syncs).toEqual([1800]);
    await expect(done).resolves.toEqual({ online: 1, total: 1, elapsedMs: 1800, timedOut: false });
  });

  it("asks for a verified connection exactly once", async () => {
    const { timers, hosts, deps } = setup(["A", "B"]);
    hosts.online.add("A");
    hosts.online.add("B");
    const done = runOneShotSync(deps);
    timers.advanceTo(20_000);
    await done;
    expect(hosts.ensureCalls).toEqual([{ verify: true }]);
  });

  it("stops at the cap when sessions never settle", async () => {
    const { timers, hosts, syncs, deps } = setup(["A"]);
    hosts.online.add("A");
    const done = runOneShotSync(deps);
    for (let at = 1000; at <= 15_000; at += 1000) {
      timers.advanceTo(at);
      hosts.changeSessions();
    }
    expect(syncs).toEqual([12_000]);
    await expect(done).resolves.toEqual({ online: 1, total: 1, elapsedMs: 12_000, timedOut: true });
  });

  // A process started by the service (boot, `dbg enable`) never mounts the root layout, so nothing
  // else boots the host runtime: no hosts, no controllers, nothing to connect.
  it("boots the host runtime and waits for its hosts when the UI never did", async () => {
    const { timers, hosts, syncs, deps } = setup([], { loaded: false });
    const done = runOneShotSync(deps);
    expect(hosts.boots).toBe(1);
    timers.advanceTo(200);
    hosts.loadRegistry(["A"]);
    timers.advanceTo(600);
    expect(syncs).toEqual([]);
    hosts.setOnline("A");
    timers.advanceTo(5000);
    expect(syncs).toEqual([2100]);
    await expect(done).resolves.toEqual({ online: 1, total: 1, elapsedMs: 2100, timedOut: false });
    expect(hosts.hostListListeners.size).toBe(0);
  });

  it("settles once an empty registry loads, without a connection event", async () => {
    const { timers, hosts, syncs, deps } = setup([], { loaded: false });
    const done = runOneShotSync(deps);
    timers.advanceTo(200);
    hosts.loadRegistry([]);
    timers.advanceTo(20_000);
    expect(syncs).toEqual([1700]);
    await expect(done).resolves.toEqual({ online: 0, total: 0, elapsedMs: 1700, timedOut: false });
  });

  it("reports a timeout when the host registry never loads", async () => {
    const { timers, syncs, deps } = setup([], { loaded: false });
    const done = runOneShotSync(deps);
    timers.advanceTo(20_000);
    expect(syncs).toEqual([11_500]);
    await expect(done).resolves.toEqual({ online: 0, total: 0, elapsedMs: 11_500, timedOut: true });
  });

  it("settles right away when every host is already online", async () => {
    const { timers, hosts, syncs, deps } = setup(["A"]);
    hosts.online.add("A");
    const done = runOneShotSync(deps);
    timers.advanceTo(5000);
    expect(syncs).toEqual([1500]);
    await expect(done).resolves.toMatchObject({ timedOut: false, elapsedMs: 1500 });
  });

  // The daemon starts a socket's idle lease at its first ping, and the client's first heartbeat
  // comes 10 s after it connects. The screen-off JS freezes when the task ends, so a socket the
  // task opened would stay open with no lease until the screen came back on.
  it("pings the connected hosts once, when it finishes", async () => {
    const { timers, hosts, pings, deps } = setup(["A"]);
    const done = runOneShotSync(deps);
    timers.advanceTo(300);
    hosts.setOnline("A");
    timers.advanceTo(1799);
    expect(pings).toEqual([]);
    timers.advanceTo(20_000);
    await done;
    expect(pings).toEqual([1800]);
  });

  it("pings the connected hosts when it gives up too", async () => {
    const { timers, pings, deps } = setup(["A"]);
    const done = runOneShotSync(deps);
    timers.advanceTo(20_000);
    await expect(done).resolves.toMatchObject({ timedOut: true });
    expect(pings).toEqual([11_500]);
  });
});
