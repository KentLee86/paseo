import { describe, expect, it } from "vitest";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { SUMMARY_STRINGS } from "../summary-strings";
import {
  DIRECTORY_PAGE_LIMIT,
  createDaemonSource,
  type AgentListEntry,
  type AgentListQuery,
  type AgentUpdatePayload,
  type DaemonSourceApi,
  type DirectoryPage,
  type WorkspaceListQuery,
  type WorkspacePayloadFields,
  type WorkspaceUpdatePayload,
} from "./daemon-source";

const SERVER = "srv_test1";
const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const STRINGS = SUMMARY_STRINGS.ko;

function at(minutesAgo: number): string {
  return new Date(NOW - minutesAgo * 60_000).toISOString();
}

function payload(input: Partial<AgentSnapshotPayload> & { id: string }): AgentSnapshotPayload {
  return {
    provider: "codex",
    cwd: "/home/me/repos/paseo",
    model: null,
    createdAt: at(60),
    updatedAt: at(5),
    lastUserMessageAt: null,
    status: "idle",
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
    title: `Agent ${input.id}`,
    labels: {},
    ...input,
  };
}

function running(id: string, input: Partial<AgentSnapshotPayload> = {}): AgentSnapshotPayload {
  return payload({
    id,
    status: "running",
    lastUserMessageAt: at(10),
    activeTurn: { turnId: `turn-${id}`, startedAt: at(10) },
    ...input,
  });
}

function question(text: string): AgentPermissionRequest {
  return {
    id: "perm-1",
    provider: "codex",
    name: "ask",
    kind: "question",
    input: { questions: [{ question: text }] },
  };
}

function workspace(
  input: Partial<WorkspacePayloadFields> & { id: string },
): WorkspacePayloadFields {
  return { name: "main", projectDisplayName: "paseo", ...input };
}

interface ListCall {
  cursor?: string;
  subscribed: boolean;
}

class FakeSubscription {
  released = 0;
  async release(): Promise<void> {
    this.released += 1;
  }
}

class FakeApi implements DaemonSourceApi {
  agentPages: AgentListEntry[][] = [[]];
  workspaceEntries: WorkspacePayloadFields[] = [];
  agentListError: Error | null = null;
  agentCalls: ListCall[] = [];
  readonly agentSubscription = new FakeSubscription();
  readonly workspaceSubscription = new FakeSubscription();
  agentHandlers = new Set<(payload: AgentUpdatePayload) => void>();
  workspaceHandlers = new Set<(payload: WorkspaceUpdatePayload) => void>();

  agents = {
    list: async (query: AgentListQuery): Promise<DirectoryPage<AgentListEntry>> => {
      this.agentCalls.push({
        cursor: query.page.cursor,
        subscribed: query.subscribe !== undefined,
      });
      if (this.agentListError) throw this.agentListError;
      const index = query.page.cursor ? Number(query.page.cursor) : 0;
      const hasMore = index + 1 < this.agentPages.length;
      return {
        entries: this.agentPages[index],
        pageInfo: { nextCursor: hasMore ? String(index + 1) : null, hasMore },
        ...(query.subscribe ? { subscription: this.agentSubscription } : {}),
      };
    },
    subscribe: (handler: (payload: AgentUpdatePayload) => void): (() => void) => {
      this.agentHandlers.add(handler);
      return () => this.agentHandlers.delete(handler);
    },
  };

  workspaces = {
    list: async (query: WorkspaceListQuery): Promise<DirectoryPage<WorkspacePayloadFields>> => ({
      entries: this.workspaceEntries,
      pageInfo: { nextCursor: null, hasMore: false },
      ...(query.subscribe ? { subscription: this.workspaceSubscription } : {}),
    }),
    subscribe: (handler: (payload: WorkspaceUpdatePayload) => void): (() => void) => {
      this.workspaceHandlers.add(handler);
      return () => this.workspaceHandlers.delete(handler);
    },
  };

  emitAgent(update: AgentUpdatePayload): void {
    for (const handler of this.agentHandlers) handler(update);
  }

  emitWorkspace(update: WorkspaceUpdatePayload): void {
    for (const handler of this.workspaceHandlers) handler(update);
  }
}

function setup(api = new FakeApi()) {
  let changes = 0;
  const source = createDaemonSource({
    api,
    serverId: SERVER,
    hostLabel: "gtr9",
    onChange: () => {
      changes += 1;
    },
  });
  return {
    api,
    source,
    changes: () => changes,
    snapshot: () => source.collect(NOW, STRINGS),
  };
}

function agentIds(snapshot: ReturnType<ReturnType<typeof setup>["snapshot"]>): string[] {
  return snapshot?.items.map((item) => item.agentId) ?? [];
}

describe("createDaemonSource", () => {
  it("reads every page and subscribes on the first one only", async () => {
    const { api, source, snapshot } = setup();
    const ids = Array.from({ length: DIRECTORY_PAGE_LIMIT + 5 }, (_, index) => `a${index}`);
    api.agentPages = [
      ids.slice(0, DIRECTORY_PAGE_LIMIT).map((id) => ({ agent: running(id) })),
      ids.slice(DIRECTORY_PAGE_LIMIT).map((id) => ({ agent: running(id) })),
    ];
    await source.load();
    expect(api.agentCalls).toEqual([
      { cursor: undefined, subscribed: true },
      { cursor: "1", subscribed: false },
    ]);
    expect(source.ready()).toBe(true);
    expect(snapshot()?.counts.running).toBe(DIRECTORY_PAGE_LIMIT + 5);
    expect(snapshot()?.hostList).toEqual([
      {
        serverId: SERVER,
        label: "gtr9",
        online: true,
        counts: { decision: 0, review: 0, running: 205 },
      },
    ]);
  });

  it("calls onChange once loaded and on each update after that", async () => {
    const { api, source, changes, snapshot } = setup();
    api.agentPages = [[{ agent: running("a1") }]];
    await source.load();
    expect(changes()).toBe(1);

    api.emitAgent({
      kind: "upsert",
      agent: running("a1", { pendingPermissions: [question("배포할까요?")] }),
    });
    expect(changes()).toBe(2);
    const result = snapshot();
    expect(result?.counts).toEqual({ decision: 1, review: 0, running: 0 });
    expect(result?.items[0]).toMatchObject({ agentId: "a1", group: "decision", kind: "question" });
    expect(result?.items[0].detail).toBe("질문: 배포할까요?");
  });

  it("drops a removed agent", async () => {
    const { api, source, snapshot } = setup();
    api.agentPages = [[{ agent: running("a1") }, { agent: running("a2") }]];
    await source.load();
    api.emitAgent({ kind: "remove", agentId: "a1" });
    expect(agentIds(snapshot())).toEqual(["a2"]);
  });

  it("hides agents of a background workspace and prefers the custom project name", async () => {
    const { api, source, snapshot } = setup();
    api.agentPages = [
      [
        { agent: running("visible", { workspaceId: "w1" }) },
        { agent: running("hidden", { workspaceId: "w2" }) },
      ],
    ];
    api.workspaceEntries = [
      workspace({ id: "w1", projectCustomName: "내 프로젝트", projectDisplayName: "paseo" }),
      workspace({ id: "w2", background: true }),
    ];
    await source.load();
    expect(agentIds(snapshot())).toEqual(["visible"]);
    expect(snapshot()?.items[0].project).toBe("내 프로젝트");

    api.emitWorkspace({ kind: "upsert", workspace: workspace({ id: "w2" }) });
    expect(agentIds(snapshot()).toSorted()).toEqual(["hidden", "visible"]);
  });

  it("keeps a subagent's decision but not its run when the parent is on this server", async () => {
    const { api, source, snapshot } = setup();
    const parentLabels = { "paseo.parent-agent-id": "parent" };
    api.agentPages = [
      [
        { agent: running("child-run", { labels: parentLabels }) },
        {
          agent: running("child-ask", {
            labels: parentLabels,
            pendingPermissions: [question("계속?")],
          }),
        },
      ],
    ];
    await source.load();
    expect(agentIds(snapshot())).toEqual(["child-ask"]);
  });

  it("releases subscriptions and ignores updates after release", async () => {
    const { api, source, changes, snapshot } = setup();
    api.agentPages = [[{ agent: running("a1") }]];
    await source.load();
    await source.release();
    expect(api.agentSubscription.released).toBe(1);
    expect(api.workspaceSubscription.released).toBe(1);
    expect(api.agentHandlers.size).toBe(0);
    expect(api.workspaceHandlers.size).toBe(0);
    api.emitAgent({ kind: "upsert", agent: running("a2") });
    expect(changes()).toBe(1);
    expect(source.ready()).toBe(false);
    expect(snapshot()).toBeNull();
  });

  it("releases a subscription that arrives after release", async () => {
    const { api, source } = setup();
    const loading = source.load();
    await source.release();
    await loading;
    expect(api.agentSubscription.released).toBe(1);
    expect(source.ready()).toBe(false);
  });

  it("rejects load and stays unready when the agent list fails", async () => {
    const { api, source, changes, snapshot } = setup();
    api.agentListError = new Error("socket closed");
    await expect(source.load()).rejects.toThrow("socket closed");
    expect(source.ready()).toBe(false);
    expect(snapshot()).toBeNull();
    expect(changes()).toBe(0);
    expect(api.agentHandlers.size).toBe(0);
    expect(api.workspaceSubscription.released).toBe(1);
  });

  it("treats a 0.16.2 running agent without activeTurn as an open turn", async () => {
    const { api, source, snapshot } = setup();
    const legacy = payload({ id: "old", status: "running", lastUserMessageAt: at(7) });
    api.agentPages = [[{ agent: legacy }]];
    await source.load();
    expect(snapshot()?.items[0]).toMatchObject({ group: "running", since: Date.parse(at(7)) });
  });

  it("counts a 0.22 agent with an open turn as running even before its status flips", async () => {
    const { api, source, snapshot } = setup();
    api.agentPages = [
      [{ agent: payload({ id: "fresh", activeTurn: { turnId: "t", startedAt: at(1) } }) }],
    ];
    await source.load();
    expect(snapshot()?.items[0]).toMatchObject({ group: "running", since: Date.parse(at(1)) });
  });
});
