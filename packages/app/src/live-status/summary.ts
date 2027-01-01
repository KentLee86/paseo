import { resolveAgentLabel } from "@/panels/tab-labels";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { deriveSidebarStateBucket } from "@/utils/sidebar-agent-state";

// The v1 snapshot the native PaseoLiveStatus module parses
// (modules/paseo-live-status/android/.../StatusSnapshot.kt). Field names, limits and the clip rule
// are part of that contract: change both sides together.

export type StatusGroup = "decision" | "review" | "running";
export type StatusKind =
  | "permission"
  | "question"
  | "plan"
  | "finished"
  | "error"
  | "running"
  | "waiting";

export interface StatusItem {
  serverId: string;
  agentId: string;
  group: StatusGroup;
  kind: StatusKind;
  title: string;
  project: string;
  detail: string;
  host: string;
  since: number;
}

export interface StatusHosts {
  total: number;
  online: number;
}

export type StatusCounts = Record<StatusGroup, number>;

/** One host's share of the snapshot. Counts are taken before items are capped. */
export interface StatusHostEntry {
  serverId: string;
  label: string;
  online: boolean;
  counts: StatusCounts;
}

export interface StatusSnapshot {
  v: 1;
  updatedAt: number;
  hosts: StatusHosts;
  counts: StatusCounts;
  items: StatusItem[];
  /** Optional v1 field: present only when the input names its hosts. */
  hostList?: StatusHostEntry[];
}

export interface StatusHostInput {
  serverId: string;
  label: string;
  online: boolean;
}

export type SummaryAgentFields = Pick<
  Agent,
  | "id"
  | "status"
  | "pendingPermissions"
  | "backgroundWork"
  | "waitingOn"
  | "requiresAttention"
  | "attentionReason"
  | "attentionTimestamp"
  | "updatedAt"
  | "createdAt"
  | "lastUserMessageAt"
  | "turn"
  | "title"
  | "cwd"
  | "archivedAt"
  | "background"
  | "parentAgentId"
  | "projectPlacement"
>;

export type SummaryWorkspaceFields = Pick<
  WorkspaceDescriptor,
  "background" | "archivingAt" | "projectCustomName" | "projectDisplayName" | "title" | "name"
>;

export interface SummaryAgent {
  serverId: string;
  hostLabel: string;
  agent: SummaryAgentFields;
  workspace: SummaryWorkspaceFields | null;
  /** `selectAgentTurnPresentation(...).isActive`: an open turn or a message still being sent. */
  turnActive: boolean;
}

export interface SummaryStrings {
  untitled: string;
  permission: string;
  question: string;
  plan: string;
  finished: string;
  error: string;
  running: string;
  waiting: string;
}

export interface StatusClassification {
  group: StatusGroup;
  kind: StatusKind;
}

export interface BuildStatusSnapshotInput {
  agents: readonly SummaryAgent[];
  hosts: StatusHosts;
  now: number;
  strings: SummaryStrings;
  hostList?: readonly StatusHostInput[];
}

export const MAX_ITEMS = 30;
export const MAX_TITLE = 60;
export const MAX_PROJECT = 32;
export const MAX_DETAIL = 80;
export const MAX_HOST = 16;
/** Unread finishes and errors older than this leave the snapshot, items and counts alike. */
export const REVIEW_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const GROUP_RANK: Record<StatusGroup, number> = { decision: 0, review: 1, running: 2 };

/**
 * Folds whitespace runs to one space and, past `max` code points, keeps `max - 1` of them plus
 * "…". Same rule as the native `StatusSnapshot.clip`, so the native re-clip is a no-op.
 */
export function truncate(value: string, max: number): string {
  const folded = value.trim().replace(/\s+/g, " ");
  const codePoints = Array.from(folded);
  if (codePoints.length <= max) {
    return folded;
  }
  return `${codePoints.slice(0, max - 1).join("")}…`;
}

export function classify(input: SummaryAgent): StatusClassification | null {
  const { agent } = input;
  const bucket = deriveSidebarStateBucket({
    status: input.turnActive ? "running" : agent.status,
    pendingPermissionCount: agent.pendingPermissions.length,
    backgroundWork: agent.backgroundWork,
    waitingOn: agent.waitingOn,
    requiresAttention: agent.requiresAttention,
    attentionReason: agent.attentionReason,
  });
  switch (bucket) {
    case "needs_input":
      return { group: "decision", kind: decisionKind(agent) };
    case "attention":
      return { group: "review", kind: "finished" };
    case "failed":
      return { group: "review", kind: "error" };
    case "running":
      return { group: "running", kind: "running" };
    case "waiting":
      return { group: "running", kind: "waiting" };
    case "done":
      return null;
  }
}

function decisionKind(agent: SummaryAgentFields): StatusKind {
  const kind = agent.pendingPermissions[0]?.kind;
  if (kind === "question") return "question";
  if (kind === "plan") return "plan";
  return "permission";
}

function isHidden(input: SummaryAgent): boolean {
  const { agent, workspace } = input;
  const agentHidden = Boolean(agent.archivedAt) || agent.background === true;
  const workspaceHidden =
    workspace !== null && (workspace.background === true || Boolean(workspace.archivingAt));
  return agentHidden || workspaceHidden;
}

function firstText(values: readonly (string | null | undefined)[]): string | null {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function firstQuestion(input: Record<string, unknown> | undefined): string | null {
  const questions = input?.questions;
  if (!Array.isArray(questions)) return null;
  const first: unknown = questions[0];
  if (typeof first !== "object" || first === null || !("question" in first)) return null;
  return typeof first.question === "string" ? first.question : null;
}

function withSubject(label: string, subject: string | null): string {
  return subject ? `${label}: ${subject}` : label;
}

function detailOf(agent: SummaryAgentFields, kind: StatusKind, strings: SummaryStrings): string {
  const request = agent.pendingPermissions[0];
  const requestName = firstText([request?.title, request?.name]);
  switch (kind) {
    case "question":
      return withSubject(strings.question, firstText([firstQuestion(request?.input), requestName]));
    case "plan":
      return strings.plan;
    case "permission":
      return withSubject(strings.permission, requestName);
    case "finished":
      return strings.finished;
    case "error":
      return strings.error;
    case "running":
      return strings.running;
    case "waiting":
      return strings.waiting;
  }
}

function projectName(input: SummaryAgent): string {
  const { agent, workspace } = input;
  const cwdSegments = agent.cwd.split(/[\\/]/).filter((segment) => segment.length > 0);
  const cwdTail = cwdSegments[cwdSegments.length - 1];
  return (
    firstText([
      workspace?.projectCustomName,
      workspace?.projectDisplayName,
      agent.projectPlacement?.projectName,
      workspace?.title,
      workspace?.name,
      cwdTail,
    ]) ?? ""
  );
}

// Running uses when the turn started, not `updatedAt`: usage updates bump `updatedAt` on every
// report, which would change the snapshot without anything visible changing.
function sinceOf(agent: SummaryAgentFields, group: StatusGroup): number {
  if (group !== "running") {
    return (agent.attentionTimestamp ?? agent.updatedAt).getTime();
  }
  const turnStartedAt = agent.turn.phase === "open" ? agent.turn.startedAt : null;
  return (turnStartedAt ?? agent.lastUserMessageAt ?? agent.createdAt).getTime();
}

function toItem(
  input: SummaryAgent,
  classification: StatusClassification,
  strings: SummaryStrings,
): StatusItem {
  const { agent } = input;
  const title = resolveAgentLabel(agent.title) ?? strings.untitled;
  return {
    serverId: input.serverId,
    agentId: agent.id,
    group: classification.group,
    kind: classification.kind,
    title: truncate(title, MAX_TITLE),
    project: truncate(projectName(input), MAX_PROJECT),
    detail: truncate(detailOf(agent, classification.kind, strings), MAX_DETAIL),
    host: truncate(input.hostLabel, MAX_HOST),
    since: sinceOf(agent, classification.group),
  };
}

function compareItems(a: StatusItem, b: StatusItem): number {
  const byGroup = GROUP_RANK[a.group] - GROUP_RANK[b.group];
  if (byGroup !== 0) return byGroup;
  if (a.since !== b.since) return b.since - a.since;
  // A fixed tie order keeps equal-time items from swapping places between snapshots.
  const byServer = a.serverId.localeCompare(b.serverId);
  return byServer !== 0 ? byServer : a.agentId.localeCompare(b.agentId);
}

function emptyCounts(): StatusCounts {
  return { decision: 0, review: 0, running: 0 };
}

export function buildStatusSnapshot(input: BuildStatusSnapshotInput): StatusSnapshot {
  const items: StatusItem[] = [];
  const counts = emptyCounts();
  const countsByHost = new Map<string, StatusCounts>();
  for (const entry of input.agents) {
    if (isHidden(entry)) continue;
    const classification = classify(entry);
    if (!classification) continue;
    // A subagent's finish and progress show on its parent; only its decisions need the user.
    const isSubagent = entry.agent.parentAgentId !== null;
    if (isSubagent && classification.group !== "decision") continue;
    const item = toItem(entry, classification, input.strings);
    // Decisions and running turns stay however old they are; only stale reviews drop out. An item
    // that crosses the limit leaves on the producer's next freshness tick.
    const isStaleReview = item.group === "review" && input.now - item.since > REVIEW_MAX_AGE_MS;
    if (isStaleReview) continue;
    counts[classification.group] += 1;
    const hostCounts = countsByHost.get(entry.serverId) ?? emptyCounts();
    hostCounts[classification.group] += 1;
    countsByHost.set(entry.serverId, hostCounts);
    items.push(item);
  }
  items.sort(compareItems);
  const snapshot: StatusSnapshot = {
    v: 1,
    updatedAt: input.now,
    hosts: { total: input.hosts.total, online: input.hosts.online },
    counts,
    items: items.slice(0, MAX_ITEMS),
  };
  if (input.hostList) {
    snapshot.hostList = input.hostList.map((host) => ({
      serverId: host.serverId,
      label: truncate(host.label, MAX_HOST),
      online: host.online,
      counts: countsByHost.get(host.serverId) ?? emptyCounts(),
    }));
  }
  return snapshot;
}

/** Compares content, ignoring `updatedAt`. */
export function snapshotContentKey(snapshot: StatusSnapshot): string {
  return JSON.stringify({ ...snapshot, updatedAt: 0 });
}
