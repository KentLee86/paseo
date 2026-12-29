import { describe, expect, it } from "vitest";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import {
  buildStatusSnapshot,
  classify,
  MAX_ITEMS,
  REVIEW_MAX_AGE_MS,
  snapshotContentKey,
  truncate,
  type SummaryAgent,
  type SummaryAgentFields,
  type SummaryStrings,
  type SummaryWorkspaceFields,
} from "./summary";

const STRINGS: SummaryStrings = {
  untitled: "Untitled",
  permission: "Permission",
  question: "Question",
  plan: "Plan approval",
  finished: "Finished",
  error: "Stopped on error",
  running: "Running",
  waiting: "Waiting on background work",
};

const NOW = Date.parse("2026-12-21T12:00:00.000Z");

function at(minutesAgo: number): Date {
  return new Date(NOW - minutesAgo * 60_000);
}

function permission(input: Partial<AgentPermissionRequest> = {}): AgentPermissionRequest {
  return { id: "perm-1", provider: "codex", name: "shell", kind: "tool", ...input };
}

function agentFields(input: Partial<SummaryAgentFields> & { id: string }): SummaryAgentFields {
  return {
    status: "idle",
    pendingPermissions: [],
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    updatedAt: at(5),
    createdAt: at(60),
    lastUserMessageAt: null,
    turn: { phase: "idle", cancellationRequestId: null },
    title: "Fix the build",
    cwd: "/home/me/repos/paseo",
    archivedAt: null,
    background: false,
    parentAgentId: null,
    projectPlacement: null,
    ...input,
  };
}

function entry(
  agent: SummaryAgentFields,
  options: {
    workspace?: SummaryWorkspaceFields | null;
    turnActive?: boolean;
    serverId?: string;
  } = {},
): SummaryAgent {
  return {
    serverId: options.serverId ?? "srv-1",
    hostLabel: "desk",
    agent,
    workspace: options.workspace ?? null,
    turnActive: options.turnActive ?? false,
  };
}

function workspace(input: Partial<SummaryWorkspaceFields> = {}): SummaryWorkspaceFields {
  return {
    background: false,
    archivingAt: null,
    projectCustomName: null,
    projectDisplayName: "paseo",
    title: null,
    name: "main",
    ...input,
  };
}

function build(agents: SummaryAgent[]) {
  return buildStatusSnapshot({
    agents,
    hosts: { total: 2, online: 1 },
    now: NOW,
    strings: STRINGS,
  });
}

describe("classify", () => {
  it("maps a question request to a decision with the first question as detail", () => {
    const agent = agentFields({
      id: "a",
      pendingPermissions: [
        permission({ kind: "question", input: { questions: [{ question: "Which branch?" }] } }),
      ],
    });
    expect(classify(entry(agent))).toEqual({ group: "decision", kind: "question" });
    expect(build([entry(agent)]).items[0]?.detail).toBe("Question: Which branch?");
  });

  it("maps a plan request to a plan decision", () => {
    const agent = agentFields({ id: "a", pendingPermissions: [permission({ kind: "plan" })] });
    expect(classify(entry(agent))).toEqual({ group: "decision", kind: "plan" });
    expect(build([entry(agent)]).items[0]?.detail).toBe("Plan approval");
  });

  it("maps a tool request to a permission decision named after the request", () => {
    const agent = agentFields({
      id: "a",
      pendingPermissions: [permission({ kind: "tool", title: "Run npm test" })],
    });
    expect(classify(entry(agent))).toEqual({ group: "decision", kind: "permission" });
    expect(build([entry(agent)]).items[0]?.detail).toBe("Permission: Run npm test");
  });

  it("keeps a permission attention without a request list as a permission decision", () => {
    const agent = agentFields({ id: "a", requiresAttention: true, attentionReason: "permission" });
    expect(classify(entry(agent))).toEqual({ group: "decision", kind: "permission" });
    expect(build([entry(agent)]).items[0]?.detail).toBe("Permission");
  });

  it("maps an unread finish to review", () => {
    const agent = agentFields({ id: "a", requiresAttention: true, attentionReason: "finished" });
    expect(classify(entry(agent))).toEqual({ group: "review", kind: "finished" });
  });

  it("maps an unread error to review", () => {
    const agent = agentFields({
      id: "a",
      status: "error",
      requiresAttention: true,
      attentionReason: "error",
    });
    expect(classify(entry(agent))).toEqual({ group: "review", kind: "error" });
  });

  it("maps an active turn to running even when the lifecycle status is idle", () => {
    const agent = agentFields({ id: "a", status: "idle" });
    expect(classify(entry(agent, { turnActive: true }))).toEqual({
      group: "running",
      kind: "running",
    });
  });

  it("maps background waiting to running/waiting", () => {
    const agent = agentFields({ id: "a", waitingOn: 2 });
    expect(classify(entry(agent))).toEqual({ group: "running", kind: "waiting" });
  });

  it("drops done agents", () => {
    expect(classify(entry(agentFields({ id: "a" })))).toBeNull();
    expect(build([entry(agentFields({ id: "a" }))]).items).toEqual([]);
  });
});

describe("buildStatusSnapshot", () => {
  const finished = { requiresAttention: true, attentionReason: "finished" as const };

  it("excludes archived, background and hidden-workspace agents", () => {
    const snapshot = build([
      entry(agentFields({ id: "archived", ...finished, archivedAt: at(1) })),
      entry(agentFields({ id: "background", ...finished, background: true })),
      entry(agentFields({ id: "ws-background", ...finished }), {
        workspace: workspace({ background: true }),
      }),
      entry(agentFields({ id: "ws-archiving", ...finished }), {
        workspace: workspace({ archivingAt: "2026-12-21T11:59:00.000Z" }),
      }),
      entry(agentFields({ id: "kept", ...finished })),
    ]);
    expect(snapshot.items.map((item) => item.agentId)).toEqual(["kept"]);
    expect(snapshot.counts).toEqual({ decision: 0, review: 1, running: 0 });
  });

  it("keeps subagents only while they need a decision", () => {
    const snapshot = build([
      entry(
        agentFields({ id: "sub-decision", parentAgentId: "p", pendingPermissions: [permission()] }),
      ),
      entry(agentFields({ id: "sub-review", parentAgentId: "p", ...finished })),
      entry(agentFields({ id: "sub-running", parentAgentId: "p" }), { turnActive: true }),
    ]);
    expect(snapshot.items.map((item) => item.agentId)).toEqual(["sub-decision"]);
    expect(snapshot.counts).toEqual({ decision: 1, review: 0, running: 0 });
  });

  it("orders decision, review, running and newest first within a group", () => {
    const snapshot = build([
      entry(agentFields({ id: "run-old", turn: open(30) }), { turnActive: true }),
      entry(agentFields({ id: "review-old", ...finished, attentionTimestamp: at(20) })),
      entry(agentFields({ id: "decision", pendingPermissions: [permission()] })),
      entry(agentFields({ id: "run-new", turn: open(2) }), { turnActive: true }),
      entry(agentFields({ id: "review-new", ...finished, attentionTimestamp: at(1) })),
    ]);
    expect(snapshot.items.map((item) => item.agentId)).toEqual([
      "decision",
      "review-new",
      "review-old",
      "run-new",
      "run-old",
    ]);
  });

  it("keeps at most 30 items while counts cover every agent", () => {
    const agents = Array.from({ length: 34 }, (_, index) =>
      entry(agentFields({ id: `run-${index}`, turn: open(index) }), { turnActive: true }),
    );
    agents.push(entry(agentFields({ id: "decision", pendingPermissions: [permission()] })));
    const snapshot = build(agents);
    expect(snapshot.items).toHaveLength(MAX_ITEMS);
    expect(snapshot.items[0]?.agentId).toBe("decision");
    expect(snapshot.counts).toEqual({ decision: 1, review: 0, running: 34 });
  });

  it("uses the turn start for running and the attention time for review", () => {
    const snapshot = build([
      entry(agentFields({ id: "run", turn: open(7), updatedAt: at(0) }), { turnActive: true }),
      entry(agentFields({ id: "review", ...finished, attentionTimestamp: at(3) })),
    ]);
    const since = Object.fromEntries(snapshot.items.map((item) => [item.agentId, item.since]));
    expect(since).toEqual({ run: at(7).getTime(), review: at(3).getTime() });
  });

  it("fills title, project and host with their fallbacks", () => {
    const snapshot = build([
      entry(agentFields({ id: "a", ...finished, title: "  new agent " }), {
        workspace: workspace({
          projectCustomName: " ",
          projectDisplayName: null,
          name: "feature-x",
        }),
      }),
      entry(agentFields({ id: "b", ...finished, attentionTimestamp: at(9), cwd: "/srv/tools/" })),
    ]);
    expect(snapshot.items.map(({ title, project, host }) => ({ title, project, host }))).toEqual([
      { title: "Untitled", project: "feature-x", host: "desk" },
      { title: "Fix the build", project: "tools", host: "desk" },
    ]);
    expect(snapshot.hosts).toEqual({ total: 2, online: 1 });
    expect(snapshot.v).toBe(1);
    expect(snapshot.updatedAt).toBe(NOW);
  });

  it("clips long strings by code point", () => {
    const longTitle = "가".repeat(100);
    const snapshot = build([entry(agentFields({ id: "a", ...finished, title: longTitle }))]);
    const title = snapshot.items[0]?.title ?? "";
    expect(Array.from(title)).toHaveLength(60);
    expect(title.endsWith("…")).toBe(true);
  });
});

describe("review age limit", () => {
  const DAY_MINUTES = REVIEW_MAX_AGE_MS / 60_000;
  const finished = { requiresAttention: true, attentionReason: "finished" as const };
  const failed = {
    status: "error" as const,
    requiresAttention: true,
    attentionReason: "error" as const,
  };

  it("keeps a review just under 24 hours old", () => {
    const snapshot = build([
      entry(agentFields({ id: "fresh", ...finished, attentionTimestamp: at(DAY_MINUTES - 1) })),
    ]);
    expect(snapshot.items.map((item) => item.agentId)).toEqual(["fresh"]);
    expect(snapshot.counts.review).toBe(1);
  });

  it("drops finished and error reviews past 24 hours from items and counts", () => {
    const snapshot = build([
      entry(
        agentFields({ id: "old-finish", ...finished, attentionTimestamp: at(DAY_MINUTES + 1) }),
      ),
      entry(agentFields({ id: "old-error", ...failed, attentionTimestamp: at(DAY_MINUTES + 1) })),
      entry(agentFields({ id: "fresh", ...finished, attentionTimestamp: at(10) })),
    ]);
    expect(snapshot.items.map((item) => item.agentId)).toEqual(["fresh"]);
    expect(snapshot.counts).toEqual({ decision: 0, review: 1, running: 0 });
  });

  it("keeps decisions and running turns of the same age", () => {
    const old = at(DAY_MINUTES + 1);
    const snapshot = build([
      entry(agentFields({ id: "decision", pendingPermissions: [permission()], updatedAt: old })),
      entry(agentFields({ id: "running", turn: open(DAY_MINUTES + 1) }), { turnActive: true }),
    ]);
    expect(snapshot.items.map((item) => item.agentId)).toEqual(["decision", "running"]);
    expect(snapshot.counts).toEqual({ decision: 1, review: 0, running: 1 });
  });

  it("falls back to updatedAt when there is no attention timestamp", () => {
    const snapshot = build([
      entry(agentFields({ id: "old", ...finished, updatedAt: at(DAY_MINUTES + 1) })),
      entry(agentFields({ id: "recent", ...finished, updatedAt: at(DAY_MINUTES - 1) })),
    ]);
    expect(snapshot.items.map((item) => item.agentId)).toEqual(["recent"]);
    expect(snapshot.counts.review).toBe(1);
  });
});

describe("hostList", () => {
  const finished = { requiresAttention: true, attentionReason: "finished" as const };
  const hostList = [
    { serverId: "srv-a", label: "desk", online: true },
    { serverId: "srv-b", label: "a-very-long-host-label-name", online: false },
    { serverId: "srv-c", label: "idle", online: true },
  ];

  function withHosts(agents: SummaryAgent[]) {
    return buildStatusSnapshot({
      agents,
      hosts: { total: 3, online: 2 },
      now: NOW,
      strings: STRINGS,
      hostList,
    });
  }

  it("counts each host separately and keeps the overall counts", () => {
    const snapshot = withHosts([
      entry(agentFields({ id: "d", pendingPermissions: [permission()] }), { serverId: "srv-a" }),
      entry(agentFields({ id: "r1", turn: open(1) }), { serverId: "srv-a", turnActive: true }),
      entry(agentFields({ id: "r2", turn: open(2) }), { serverId: "srv-a", turnActive: true }),
      entry(agentFields({ id: "v", ...finished }), { serverId: "srv-b" }),
    ]);
    expect(snapshot.hostList).toEqual([
      {
        serverId: "srv-a",
        label: "desk",
        online: true,
        counts: { decision: 1, review: 0, running: 2 },
      },
      {
        serverId: "srv-b",
        label: "a-very-long-hos…",
        online: false,
        counts: { decision: 0, review: 1, running: 0 },
      },
      {
        serverId: "srv-c",
        label: "idle",
        online: true,
        counts: { decision: 0, review: 0, running: 0 },
      },
    ]);
    expect(snapshot.counts).toEqual({ decision: 1, review: 1, running: 2 });
  });

  it("counts a host before the item cap", () => {
    const agents = Array.from({ length: 35 }, (_, index) =>
      entry(agentFields({ id: `run-${index}`, turn: open(index) }), {
        serverId: "srv-a",
        turnActive: true,
      }),
    );
    const snapshot = withHosts(agents);
    expect(snapshot.items).toHaveLength(MAX_ITEMS);
    expect(snapshot.hostList?.[0]?.counts.running).toBe(35);
  });

  it("leaves the key out when the input has no host list", () => {
    const snapshot = build([entry(agentFields({ id: "a", ...finished }))]);
    expect("hostList" in snapshot).toBe(false);
  });
});

describe("truncate", () => {
  it("folds whitespace and leaves short text alone", () => {
    expect(truncate("  a \n\t b  ", 10)).toBe("a b");
  });

  it("keeps max - 1 code points plus an ellipsis", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
  });

  it("never splits a surrogate pair", () => {
    expect(truncate("😀😀😀😀", 3)).toBe("😀😀…");
  });

  it("is a no-op on its own output", () => {
    const once = truncate("x".repeat(100), 60);
    expect(truncate(once, 60)).toBe(once);
  });
});

describe("snapshotContentKey", () => {
  it("ignores updatedAt and sees content changes", () => {
    const agents = [
      entry(agentFields({ id: "a", requiresAttention: true, attentionReason: "finished" })),
    ];
    const first = buildStatusSnapshot({
      agents,
      hosts: { total: 1, online: 1 },
      now: 1,
      strings: STRINGS,
    });
    const later = buildStatusSnapshot({
      agents,
      hosts: { total: 1, online: 1 },
      now: 2,
      strings: STRINGS,
    });
    const offline = buildStatusSnapshot({
      agents,
      hosts: { total: 1, online: 0 },
      now: 2,
      strings: STRINGS,
    });
    expect(snapshotContentKey(later)).toBe(snapshotContentKey(first));
    expect(snapshotContentKey(offline)).not.toBe(snapshotContentKey(first));
  });
});

function open(minutesAgo: number): SummaryAgentFields["turn"] {
  return {
    phase: "open",
    turnId: `turn-${minutesAgo}`,
    startedAt: at(minutesAgo),
    cancellationRequestId: null,
  };
}
