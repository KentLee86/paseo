import type { StatusSnapshot } from "../summary";
import {
  encodeHostSummary,
  hostSummaryContentKey,
  toHostSummary,
  utf8Length,
  type HostSummaryV1,
} from "./host-summary";

// Publishes one host's summary to ntfy: once on start, then batched changes, a heartbeat while
// nothing changes, retries on failure and a last `off` on stop. Rules: plan 3.4.

export const DEFAULT_BATCH_MS = 2000;
export const DEFAULT_HEARTBEAT_MS = 600_000;
export const DEFAULT_RETRY_MS: readonly number[] = [2000, 5000, 15_000, 30_000, 60_000];
export const OFF_TIMEOUT_MS = 10_000;
/** After a 401 or 403: one try ten minutes later, not the retry ladder. */
export const DEFAULT_AUTH_HOLD_MS = 600_000;
/** After a 429 without Retry-After. */
export const RATE_LIMIT_REST_MS = 60_000;

/**
 * What a `send` rejection may carry. ntfy counts every refused token against the address's auth
 * budget, which all nalke-push apps behind the same proxy share, so a refusal stops the retries.
 */
export interface SendFailure {
  status?: number;
  retryAfterMs?: number;
}

export interface PublisherClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface PublisherLogEvent {
  ev: "change" | "published" | "skip" | "retry" | "hold" | "off";
  seq: number;
  at: number;
  hb?: boolean;
  bytes?: number;
  key?: string;
  reason?: string;
  delayMs?: number;
}

export interface HostPublisherDeps {
  serverId: string;
  boot: string;
  hostLabel: string;
  /** Null while the source is not ready; nothing is published then, not even a heartbeat. */
  collect(now: number): StatusSnapshot | null;
  /** Rejects when the message was not accepted. */
  send(body: string): Promise<void>;
  clock: PublisherClock;
  log?(event: PublisherLogEvent): void;
  /** How long a change waits for others before it is sent. */
  batchMs?: number;
  /**
   * The same wait for a change that asks nothing of the user: a chat started, moved on or finished.
   * A new or settled decision or failure keeps `batchMs`. Defaults to `batchMs`.
   */
  calmBatchMs?: number;
  heartbeatMs?: number;
  retryMs?: readonly number[];
  authHoldMs?: number;
}

export interface HostPublisherStats {
  seq: number;
  published: number;
  failures: number;
  lastPublishedAt: number;
}

export interface HostPublisher {
  start(): void;
  notifyChange(): void;
  stop(options?: { sendOff?: boolean }): Promise<void>;
  stats(): HostPublisherStats;
}

/** Why an attempt runs. A higher rank wins when two are pending; `change` alone may be skipped. */
type Reason = "change" | "heartbeat" | "start";

const REASON_RANK: Record<Reason, number> = { change: 1, heartbeat: 2, start: 3 };

function stronger(a: Reason | null, b: Reason): Reason {
  return a !== null && REASON_RANK[a] >= REASON_RANK[b] ? a : b;
}

/** FNV-1a 32-bit, for logs only: lets two log lines be compared without printing the content. */
export function fnv1a32(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** What must reach the phone soon: which chats wait for a decision or failed. */
function urgentKeyOf(summary: Pick<HostSummaryV1, "c" | "i">): string {
  const urgent = summary.i.filter((item) => item.g === "d" || item.k === "error");
  return JSON.stringify([summary.c[0], urgent.map((item) => [item.a, item.k])]);
}

interface Hold {
  reason: "auth" | "rate-limit";
  delayMs: number;
}

function holdFor(error: unknown, authHoldMs: number): Hold | null {
  if (typeof error !== "object" || error === null) return null;
  const { status, retryAfterMs } = error as SendFailure;
  if (status === 401 || status === 403) return { reason: "auth", delayMs: authHoldMs };
  if (status !== 429) return null;
  const valid = typeof retryAfterMs === "number" && retryAfterMs >= 0;
  return { reason: "rate-limit", delayMs: valid ? retryAfterMs : RATE_LIMIT_REST_MS };
}

function emptySnapshot(now: number): StatusSnapshot {
  return {
    v: 1,
    updatedAt: now,
    hosts: { total: 1, online: 1 },
    counts: { decision: 0, review: 0, running: 0 },
    items: [],
  };
}

export function createHostPublisher(deps: HostPublisherDeps): HostPublisher {
  const { clock } = deps;
  const batchMs = deps.batchMs ?? DEFAULT_BATCH_MS;
  const calmBatchMs = Math.max(deps.calmBatchMs ?? batchMs, batchMs);
  const heartbeatMs = deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const retryMs = deps.retryMs ?? DEFAULT_RETRY_MS;
  const authHoldMs = deps.authHoldMs ?? DEFAULT_AUTH_HOLD_MS;
  const log = deps.log ?? (() => {});

  let started = false;
  let stopped = false;
  let seq = 0;
  let published = 0;
  let failures = 0;
  let lastPublishedAt = 0;
  // Content of the last message ntfy accepted. Null before the first one and after the source
  // dropped out, so the next attempt publishes even if the content looks the same.
  let lastKey: string | null = null;
  let lastUrgentKey: string | null = null;
  let batchTimer: unknown = null;
  // The timer ends in a look at the state; false while it only waits for `calmDueAt`.
  let batchLooks = false;
  let calmDueAt = 0;
  let heartbeatTimer: unknown = null;
  let retryTimer: unknown = null;
  let retryReason: Reason | null = null;
  let retryStep = 0;
  // While set, nothing is sent; changes wait in `retryReason` for the one try when the hold ends.
  let holding: Hold["reason"] | null = null;
  let pending: Reason | null = null;
  let draining: Promise<void> | null = null;

  function clearTimer(handle: unknown): null {
    if (handle !== null) clock.clearTimeout(handle);
    return null;
  }

  function scheduleHeartbeat(): void {
    heartbeatTimer = clearTimer(heartbeatTimer);
    heartbeatTimer = clock.setTimeout(() => {
      heartbeatTimer = null;
      request("heartbeat");
    }, heartbeatMs);
  }

  function scheduleRetry(reason: Reason): void {
    retryReason = stronger(retryReason, reason);
    const delayMs = retryMs[Math.min(retryStep, retryMs.length - 1)];
    retryStep += 1;
    retryTimer = clearTimer(retryTimer);
    retryTimer = clock.setTimeout(() => {
      retryTimer = null;
      const due = retryReason ?? "change";
      retryReason = null;
      request(due);
    }, delayMs);
    log({ ev: "retry", seq, at: clock.now(), reason, delayMs });
  }

  function startHold(reason: Reason, hold: Hold): void {
    retryReason = stronger(retryReason, reason);
    holding = hold.reason;
    retryTimer = clearTimer(retryTimer);
    retryTimer = clock.setTimeout(() => {
      retryTimer = null;
      holding = null;
      const due = retryReason ?? "change";
      retryReason = null;
      request(due);
    }, hold.delayMs);
    log({ ev: "hold", seq, at: clock.now(), reason: hold.reason, delayMs: hold.delayMs });
  }

  function build(now: number, off: boolean): HostSummaryV1 | null {
    const snapshot = off ? (deps.collect(now) ?? emptySnapshot(now)) : deps.collect(now);
    if (!snapshot) return null;
    return toHostSummary(snapshot, {
      sid: deps.serverId,
      boot: deps.boot,
      seq: seq + 1,
      at: now,
      hb: false,
      off,
      h: deps.hostLabel,
    });
  }

  /** Resolves null when ntfy accepted the message, else the rejection. */
  async function deliver(summary: HostSummaryV1, key: string): Promise<{ error: unknown } | null> {
    seq = summary.seq;
    const body = encodeHostSummary(summary);
    const failure = await deps.send(body).then(
      () => null,
      (error: unknown) => ({ error }),
    );
    if (failure) {
      failures += 1;
      return failure;
    }
    lastKey = key;
    lastUrgentKey = urgentKeyOf(summary);
    published += 1;
    lastPublishedAt = summary.at;
    log({
      ev: summary.off ? "off" : "published",
      seq: summary.seq,
      at: summary.at,
      hb: summary.hb,
      bytes: utf8Length(body),
      key: fnv1a32(key),
    });
    return null;
  }

  async function attempt(reason: Reason): Promise<void> {
    const now = clock.now();
    const draft = build(now, false);
    if (!draft) {
      lastKey = null;
      lastUrgentKey = null;
      log({ ev: "skip", seq, at: now, reason: "not-ready" });
      return;
    }
    const key = hostSummaryContentKey(draft);
    if (reason === "change" && key === lastKey) {
      log({ ev: "skip", seq, at: now, reason: "unchanged", key: fnv1a32(key) });
      return;
    }
    // A heartbeat that finds new content (a review aging out) goes out as a change.
    const summary = { ...draft, hb: reason === "heartbeat" && key === lastKey };
    const failure = await deliver(summary, key);
    if (stopped) return;
    if (failure) {
      const hold = holdFor(failure.error, authHoldMs);
      if (hold) startHold(reason, hold);
      else scheduleRetry(reason);
      return;
    }
    retryStep = 0;
    retryReason = null;
    retryTimer = clearTimer(retryTimer);
    scheduleHeartbeat();
  }

  function takePending(): Reason | null {
    if (stopped) return null;
    if (holding) {
      if (pending) retryReason = stronger(retryReason, pending);
      pending = null;
      return null;
    }
    const reason = pending;
    pending = null;
    return reason;
  }

  async function drain(): Promise<void> {
    for (let reason = takePending(); reason !== null; reason = takePending()) {
      await attempt(reason);
    }
  }

  function request(reason: Reason): void {
    if (stopped) return;
    if (holding) {
      retryReason = stronger(retryReason, reason);
      return;
    }
    pending = stronger(pending, reason);
    if (draining) return;
    draining = drain().finally(() => {
      draining = null;
    });
  }

  function start(): void {
    if (started || stopped) return;
    started = true;
    request("start");
  }

  /** Unknown counts as urgent: before the first accepted message, or while the source is away. */
  function isUrgentNow(now: number): boolean {
    if (lastUrgentKey === null) return true;
    const draft = build(now, false);
    return draft === null || urgentKeyOf(draft) !== lastUrgentKey;
  }

  function armBatch(at: number, looks: boolean): void {
    batchTimer = clearTimer(batchTimer);
    batchLooks = looks;
    batchTimer = clock.setTimeout(endBatch, at - clock.now());
  }

  // Reading the state walks every chat on the host, so a batch looks at most once per `batchMs`,
  // however many changes come in.
  function endBatch(): void {
    batchTimer = null;
    const now = clock.now();
    if (now < calmDueAt && !isUrgentNow(now)) {
      armBatch(calmDueAt, false);
      return;
    }
    request("change");
  }

  function notifyChange(): void {
    if (!started || stopped) return;
    const now = clock.now();
    if (batchTimer === null) {
      calmDueAt = now + calmBatchMs;
      log({ ev: "change", seq, at: now });
    } else if (batchLooks) {
      return;
    }
    armBatch(Math.min(now + batchMs, calmDueAt), true);
  }

  async function sendOff(): Promise<void> {
    const now = clock.now();
    if (holding === "auth") {
      log({ ev: "skip", seq, at: now, reason: "off-auth-hold" });
      return;
    }
    const summary = build(now, true);
    if (!summary) return;
    let timer: unknown = null;
    const timeout = new Promise<void>((resolve) => {
      timer = clock.setTimeout(resolve, OFF_TIMEOUT_MS);
    });
    await Promise.race([deliver(summary, hostSummaryContentKey(summary)), timeout]);
    clearTimer(timer);
  }

  async function stop(options: { sendOff?: boolean } = {}): Promise<void> {
    if (stopped) return;
    stopped = true;
    pending = null;
    batchTimer = clearTimer(batchTimer);
    heartbeatTimer = clearTimer(heartbeatTimer);
    retryTimer = clearTimer(retryTimer);
    if (draining) await draining;
    if (options.sendOff && started) await sendOff();
  }

  return {
    start,
    notifyChange,
    stop,
    stats: () => ({ seq, published, failures, lastPublishedAt }),
  };
}
