import type { ProducerHostRuntime } from "./producer";

// Native starts this as a headless task when a host's push went stale with the screen off: connect,
// wait for the hosts and their sessions to settle, send one snapshot, and finish. JS timers run
// while the task is open. Native gives it 15 s; everything here ends within `maxMs`.

export const ONE_SHOT_ONLINE_WAIT_MS = 10_000;
export const ONE_SHOT_SETTLE_MS = 1500;
export const ONE_SHOT_MAX_MS = 12_000;

export interface OneShotTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface OneShotDeps {
  runtime: Pick<
    ProducerHostRuntime,
    | "getHosts"
    | "isOnline"
    | "subscribeAll"
    | "subscribeHostList"
    | "ensureConnectedAll"
    | "boot"
    | "isHostRegistryLoaded"
  >;
  subscribeSessions(listener: () => void): () => void;
  syncNow(): void;
  /**
   * Put a ping on every connected host's socket. The daemon starts a socket's idle lease at its
   * first ping, and the client's first heartbeat comes 10 s after it connects. Once the task ends
   * the screen-off JS freezes, so a socket the task opened would stay open with no lease until the
   * screen came back on. After this ping the daemon closes it about 45 s later, as it does when the
   * screen turns off with the app open.
   */
  pingConnected(): void;
  timers: OneShotTimers;
  now(): number;
}

export interface OneShotOptions {
  /** Hosts to wait for; empty or absent means every host. Unknown ids are ignored. */
  serverIds?: readonly string[];
  onlineWaitMs?: number;
  settleMs?: number;
  maxMs?: number;
}

export interface OneShotResult {
  online: number;
  total: number;
  elapsedMs: number;
  /**
   * The host registry never loaded, a target host was still offline at the end, or sessions never
   * settled before `maxMs`.
   */
  timedOut: boolean;
}

export function runOneShotSync(
  deps: OneShotDeps,
  options: OneShotOptions = {},
): Promise<OneShotResult> {
  const { runtime, timers } = deps;
  const onlineWaitMs = options.onlineWaitMs ?? ONE_SHOT_ONLINE_WAIT_MS;
  const settleMs = options.settleMs ?? ONE_SHOT_SETTLE_MS;
  const maxMs = options.maxMs ?? ONE_SHOT_MAX_MS;
  const wanted =
    options.serverIds && options.serverIds.length > 0 ? new Set(options.serverIds) : null;
  const startedAt = deps.now();

  function targets(): string[] {
    const ids = runtime.getHosts().map((host) => host.serverId);
    return wanted ? ids.filter((id) => wanted.has(id)) : ids;
  }

  function onlineCount(ids: readonly string[]): number {
    return ids.filter((id) => runtime.isOnline(id)).length;
  }

  /** Before the registry loads there are no hosts yet, which is not the same as all online. */
  function allTargetsOnline(): boolean {
    if (!runtime.isHostRegistryLoaded()) return false;
    const ids = targets();
    return onlineCount(ids) === ids.length;
  }

  return new Promise<OneShotResult>((resolve) => {
    let settling = false;
    let finished = false;
    let onlineTimer: unknown = null;
    let settleTimer: unknown = null;
    const handles: (() => void)[] = [];

    function clear(handle: unknown): null {
      if (handle !== null) timers.clearTimeout(handle);
      return null;
    }

    function finish(hitMax: boolean): void {
      if (finished) return;
      finished = true;
      onlineTimer = clear(onlineTimer);
      settleTimer = clear(settleTimer);
      for (const release of handles) release();
      deps.syncNow();
      deps.pingConnected();
      const ids = targets();
      const online = onlineCount(ids);
      resolve({
        online,
        total: ids.length,
        elapsedMs: deps.now() - startedAt,
        timedOut: hitMax || !runtime.isHostRegistryLoaded() || online < ids.length,
      });
    }

    function armSettle(): void {
      settleTimer = clear(settleTimer);
      settleTimer = timers.setTimeout(() => finish(false), settleMs);
    }

    function startSettling(): void {
      if (settling || finished) return;
      settling = true;
      onlineTimer = clear(onlineTimer);
      armSettle();
    }

    function onHosts(): void {
      if (!settling && allTargetsOnline()) startSettling();
    }

    const maxTimer = timers.setTimeout(() => finish(true), maxMs);
    handles.push(
      () => timers.clearTimeout(maxTimer),
      runtime.subscribeAll(onHosts),
      runtime.subscribeHostList(onHosts),
      deps.subscribeSessions(() => {
        if (settling) armSettle();
      }),
    );
    // Hosts that stay offline will not send anything; settle what the others sent.
    onlineTimer = timers.setTimeout(startSettling, onlineWaitMs);
    // New controllers connect as they are created, so a cold boot needs no second ensure.
    runtime.boot();
    runtime.ensureConnectedAll({ verify: true });
    onHosts();
  });
}
