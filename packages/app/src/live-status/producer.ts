import { selectAgentTurnPresentation, type SessionState } from "@/stores/session-store";
import {
  buildStatusSnapshot,
  snapshotContentKey,
  type SummaryAgent,
  type SummaryStrings,
} from "./summary";

/**
 * While the screen is on the keep-alive task keeps JS timers running, so this tick tells native
 * the source is alive even when nothing changes. Native marks the snapshot stale after 150 s
 * without a call (StatusSnapshot.kt `FreshnessRule.STALE_AFTER_MS`).
 */
export const FRESHNESS_TICK_MS = 60_000;

export interface ProducerHost {
  serverId: string;
  label: string;
}

/** What the producer needs from `HostRuntimeStore`. */
export interface ProducerHostRuntime {
  getHosts(): readonly ProducerHost[];
  /** Connected and its agent list loaded (see `isHostLiveForSnapshot`). */
  isOnline(serverId: string): boolean;
  /** Any host's connection state changed. */
  subscribeAll(listener: () => void): () => void;
  subscribeHostList(listener: () => void): () => void;
  /** Keeps the host's agent directory subscribed until the returned release runs. */
  acquireDirectoryDemand(serverId: string): () => void;
  ensureConnectedAll(options: { verify: boolean }): void;
  /**
   * Loads the host registry and starts its connections. The root layout does this when the UI
   * mounts; a process the service started with no activity never mounts it. Idempotent.
   */
  boot(): void;
  isHostRegistryLoaded(): boolean;
}

export type ProducerSessions = Record<string, SessionState | undefined>;

export interface ProducerSessionSource {
  getSessions(): ProducerSessions;
  subscribeSessions(listener: (sessions: ProducerSessions) => void): () => void;
}

/** What the producer needs from the PaseoLiveStatus module. */
export interface ProducerNative {
  setSnapshot(json: string): boolean;
  onWake(listener: () => void): () => void;
}

export interface LiveStatusProducerDeps {
  runtime: ProducerHostRuntime;
  sessions: ProducerSessionSource;
  native: ProducerNative;
  strings(): SummaryStrings;
  now(): number;
}

export interface LiveStatusProducer {
  setActive(active: boolean): void;
  /** Sends the current snapshot now, changed or not (the one-shot sync's last step). */
  syncNow(): void;
  dispose(): void;
}

interface SeenSession {
  agents: SessionState["agents"];
  workspaces: SessionState["workspaces"];
  submissions: SessionState["messageSubmissions"];
}

function collectAgents(runtime: ProducerHostRuntime, sessions: ProducerSessions): SummaryAgent[] {
  const agents: SummaryAgent[] = [];
  for (const host of runtime.getHosts()) {
    const session = sessions[host.serverId];
    if (!session) continue;
    for (const agent of session.agents.values()) {
      const workspace = agent.workspaceId ? session.workspaces.get(agent.workspaceId) : undefined;
      agents.push({
        serverId: host.serverId,
        hostLabel: host.label,
        agent,
        workspace: workspace ?? null,
        turnActive: selectAgentTurnPresentation(session, agent.id).isActive,
      });
    }
  }
  return agents;
}

/**
 * Sends a status snapshot to native whenever its content changes. Lives outside React so it keeps
 * working with no screen mounted. Coalesces store bursts on a microtask, not `setTimeout`, because
 * JS timers stop while the activity is paused and no keep-alive task is open.
 */
export function createLiveStatusProducer(deps: LiveStatusProducerDeps): LiveStatusProducer {
  const { runtime, sessions, native } = deps;
  // The sidebar only subscribes to a host's agent directory while it is open, so hold demand on
  // every host ourselves for as long as the feature is on.
  const demand = new Map<string, () => void>();
  const seen = new Map<string, SeenSession>();
  let active = false;
  let sawLiveHost = false;
  let scheduled = false;
  let lastKey = "";

  function syncDemand(): void {
    const ids = new Set(runtime.getHosts().map((host) => host.serverId));
    for (const [id, release] of demand) {
      if (active && ids.has(id)) continue;
      release();
      demand.delete(id);
    }
    if (!active) return;
    for (const id of ids) {
      if (!demand.has(id)) demand.set(id, runtime.acquireDirectoryDemand(id));
    }
  }

  function flush(options: { force: boolean }): void {
    scheduled = false;
    // Before the registry loads there are no hosts, and native shows a host-less snapshot as live.
    // The host list event that follows the load schedules the first send.
    if (!active || !runtime.isHostRegistryLoaded()) return;
    const hostList = runtime.getHosts().map((host) => ({
      serverId: host.serverId,
      label: host.label,
      online: runtime.isOnline(host.serverId),
    }));
    const online = hostList.filter((host) => host.online).length;
    if (online > 0) sawLiveHost = true;
    // Until a host has connected and loaded its agents, the hosts are offline and their counts are
    // zero only because nothing has loaded. Native keeps its saved snapshot until the first one
    // arrives, so wait rather than replace those counts with 0/0/0.
    if (!sawLiveHost && hostList.length > 0) return;
    const snapshot = buildStatusSnapshot({
      agents: collectAgents(runtime, sessions.getSessions()),
      hosts: { total: hostList.length, online },
      now: deps.now(),
      strings: deps.strings(),
      hostList,
    });
    const key = snapshotContentKey(snapshot);
    if (key === lastKey && !options.force) return;
    lastKey = key;
    native.setSnapshot(JSON.stringify(snapshot));
  }

  function schedule(): void {
    if (scheduled || !active) return;
    scheduled = true;
    void Promise.resolve().then(() => flush({ force: false }));
  }

  // `sessions` gets a new reference on every streamed token; only the maps the summary reads matter.
  function onSessions(next: ProducerSessions): void {
    let changed = false;
    for (const [id, session] of Object.entries(next)) {
      if (!session) continue;
      const prev = seen.get(id);
      const same =
        prev !== undefined &&
        prev.agents === session.agents &&
        prev.workspaces === session.workspaces &&
        prev.submissions === session.messageSubmissions;
      if (same) continue;
      seen.set(id, {
        agents: session.agents,
        workspaces: session.workspaces,
        submissions: session.messageSubmissions,
      });
      changed = true;
    }
    if (changed) schedule();
  }

  function onHostList(): void {
    syncDemand();
    schedule();
  }

  function onWake(): void {
    if (!active) return;
    runtime.boot();
    runtime.ensureConnectedAll({ verify: true });
    flush({ force: true });
  }

  const unsubscribeSessions = sessions.subscribeSessions(onSessions);
  const unsubscribeRuntime = runtime.subscribeAll(schedule);
  const unsubscribeHostList = runtime.subscribeHostList(onHostList);
  const unsubscribeWake = native.onWake(onWake);
  const tick = setInterval(() => flush({ force: true }), FRESHNESS_TICK_MS);

  return {
    setActive(next) {
      if (active === next) return;
      active = next;
      lastKey = "";
      if (active) runtime.boot();
      syncDemand();
      if (active) flush({ force: true });
    },
    syncNow() {
      if (active) flush({ force: true });
    },
    dispose() {
      active = false;
      syncDemand();
      unsubscribeSessions();
      unsubscribeRuntime();
      unsubscribeHostList();
      unsubscribeWake();
      clearInterval(tick);
    },
  };
}
