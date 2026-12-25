import type { AgentSnapshotPayload, ProjectPlacementPayload } from "@getpaseo/protocol/messages";
import { resolveTurnPresentation } from "@/timeline/turn-liveness";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import {
  buildStatusSnapshot,
  type StatusSnapshot,
  type SummaryAgent,
  type SummaryAgentFields,
  type SummaryStrings,
  type SummaryWorkspaceFields,
} from "../summary";

// Reads one daemon's agent and workspace directories through the plugin-facing PaseoApi (0.16.2 and
// 0.22 have the same shape) and turns them into the app's status snapshot, so the publisher applies
// exactly the rules the app shows.

export const DIRECTORY_PAGE_LIMIT = 200;

export interface PageQuery {
  limit: number;
  cursor?: string;
}

export interface AgentListQuery {
  scope: "active";
  page: PageQuery;
  subscribe?: Record<string, never>;
}

export interface WorkspaceListQuery {
  page: PageQuery;
  subscribe?: Record<string, never>;
}

export interface ReleasableSubscription {
  release(): Promise<void>;
}

export interface DirectoryPage<Entry> {
  entries: Entry[];
  pageInfo: { nextCursor: string | null; hasMore: boolean };
  /** Present on the page requested with `subscribe`. */
  subscription?: ReleasableSubscription;
}

export interface AgentListEntry {
  agent: AgentSnapshotPayload;
  project?: ProjectPlacementPayload | null;
}

/** The workspace fields the summary reads, as they arrive on the wire. */
export interface WorkspacePayloadFields {
  id: string;
  name: string;
  title?: string | null;
  background?: boolean;
  archivingAt?: string | null;
  projectCustomName?: string | null;
  projectDisplayName: string | null;
}

export type AgentUpdatePayload =
  | { kind: "upsert"; agent: AgentSnapshotPayload; project?: ProjectPlacementPayload | null }
  | { kind: "remove"; agentId: string };

export type WorkspaceUpdatePayload =
  | { kind: "upsert"; workspace: WorkspacePayloadFields }
  | { kind: "remove"; id: string };

/** The part of PaseoApi the source uses. Structural, so either daemon version's `paseo` fits. */
export interface DaemonSourceApi {
  agents: {
    list(query: AgentListQuery): Promise<DirectoryPage<AgentListEntry>>;
    subscribe(handler: (payload: AgentUpdatePayload) => void): () => void;
  };
  workspaces: {
    list(query: WorkspaceListQuery): Promise<DirectoryPage<WorkspacePayloadFields>>;
    subscribe(handler: (payload: WorkspaceUpdatePayload) => void): () => void;
  };
}

export interface DaemonSourceInput {
  api: DaemonSourceApi;
  serverId: string;
  hostLabel: string;
  onChange(): void;
}

export interface DaemonSource {
  load(): Promise<void>;
  ready(): boolean;
  /** Null until `load` has finished, and again after `release`. */
  collect(now: number, strings: SummaryStrings): StatusSnapshot | null;
  release(): Promise<void>;
}

type SourceAgent = SummaryAgentFields & { workspaceId?: string };

function toWorkspace(payload: WorkspacePayloadFields): SummaryWorkspaceFields {
  return {
    background: payload.background ?? false,
    archivingAt: payload.archivingAt ?? null,
    projectCustomName: payload.projectCustomName ?? null,
    projectDisplayName: payload.projectDisplayName,
    title: payload.title ?? null,
    name: payload.name,
  };
}

function firstPage(cursor: string | null): PageQuery {
  return cursor ? { limit: DIRECTORY_PAGE_LIMIT, cursor } : { limit: DIRECTORY_PAGE_LIMIT };
}

/** Reads every page; only the first one subscribes, as the app's directory sync does. */
async function readAllPages<Entry>(
  list: (page: PageQuery, subscribe: boolean) => Promise<DirectoryPage<Entry>>,
  keep: (subscription: ReleasableSubscription) => void,
): Promise<Entry[]> {
  const entries: Entry[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await list(firstPage(cursor), cursor === null);
    if (page.subscription) keep(page.subscription);
    entries.push(...page.entries);
    if (!page.pageInfo.hasMore || !page.pageInfo.nextCursor) return entries;
    cursor = page.pageInfo.nextCursor;
  }
}

export function createDaemonSource(input: DaemonSourceInput): DaemonSource {
  const { api, serverId } = input;
  const agents = new Map<string, SourceAgent>();
  const workspaces = new Map<string, SummaryWorkspaceFields>();
  let subscriptions: ReleasableSubscription[] = [];
  let unlisten: (() => void)[] = [];
  let isReady = false;
  // Bumped by release so a load still in flight cannot mark a released source ready.
  let generation = 0;

  function putAgent(payload: AgentSnapshotPayload, project: ProjectPlacementPayload | null): void {
    agents.set(payload.id, {
      ...normalizeAgentSnapshot(payload, serverId),
      projectPlacement: project,
    });
  }

  function onAgentUpdate(payload: AgentUpdatePayload): void {
    if (payload.kind === "upsert") putAgent(payload.agent, payload.project ?? null);
    else agents.delete(payload.agentId);
    if (isReady) input.onChange();
  }

  function onWorkspaceUpdate(payload: WorkspaceUpdatePayload): void {
    if (payload.kind === "upsert")
      workspaces.set(payload.workspace.id, toWorkspace(payload.workspace));
    else workspaces.delete(payload.id);
    if (isReady) input.onChange();
  }

  async function teardown(): Promise<void> {
    isReady = false;
    generation += 1;
    for (const stop of unlisten) stop();
    unlisten = [];
    const pending = subscriptions;
    subscriptions = [];
    agents.clear();
    workspaces.clear();
    await Promise.all(pending.map((subscription) => subscription.release()));
  }

  async function load(): Promise<void> {
    const loadGeneration = generation;
    // Listen first so no update between the snapshot and the subscription is lost.
    unlisten.push(api.agents.subscribe(onAgentUpdate), api.workspaces.subscribe(onWorkspaceUpdate));
    function keep(subscription: ReleasableSubscription): void {
      if (loadGeneration === generation) subscriptions.push(subscription);
      else void subscription.release();
    }
    try {
      const [agentEntries, workspaceEntries] = await Promise.all([
        readAllPages(
          (page, subscribe) =>
            api.agents.list({ scope: "active", page, ...(subscribe ? { subscribe: {} } : {}) }),
          keep,
        ),
        readAllPages(
          (page, subscribe) =>
            api.workspaces.list({ page, ...(subscribe ? { subscribe: {} } : {}) }),
          keep,
        ),
      ]);
      if (loadGeneration !== generation) return;
      for (const entry of agentEntries) putAgent(entry.agent, entry.project ?? null);
      for (const workspace of workspaceEntries)
        workspaces.set(workspace.id, toWorkspace(workspace));
    } catch (error) {
      await teardown();
      throw error;
    }
    isReady = true;
    input.onChange();
  }

  function collect(now: number, strings: SummaryStrings): StatusSnapshot | null {
    if (!isReady) return null;
    const entries: SummaryAgent[] = [];
    for (const agent of agents.values()) {
      const workspace = agent.workspaceId ? workspaces.get(agent.workspaceId) : undefined;
      entries.push({
        serverId,
        hostLabel: input.hostLabel,
        agent,
        workspace: workspace ?? null,
        turnActive: resolveTurnPresentation(agent.turn, false).isActive,
      });
    }
    return buildStatusSnapshot({
      agents: entries,
      hosts: { total: 1, online: 1 },
      hostList: [{ serverId, label: input.hostLabel, online: true }],
      now,
      strings,
    });
  }

  return { load, ready: () => isReady, collect, release: teardown };
}
