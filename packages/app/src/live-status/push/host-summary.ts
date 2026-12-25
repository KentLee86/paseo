import { truncate, type StatusGroup, type StatusKind, type StatusSnapshot } from "../summary";

// One ntfy message per publish: the whole state of one host. The native side parses it in
// HostSummary.kt; field names and limits are that contract.

export const HOST_SUMMARY_TYPE = "paseo.ls.host";
export const MAX_PUSH_ITEMS = 8;
/** Below ntfy's 4096-byte `message-size-limit`, with room for escaping and future fields. */
export const MAX_BODY_BYTES = 3800;
export const PUSH_MAX_TITLE = 40;
export const PUSH_MAX_PROJECT = 24;
export const PUSH_MAX_DETAIL = 60;
export const PUSH_MAX_HOST = 16;

export type PushGroup = "d" | "r" | "n";

export interface PushItem {
  a: string;
  g: PushGroup;
  k: StatusKind;
  ti: string;
  p: string;
  d: string;
  s: number;
}

export interface HostSummaryV1 {
  t: typeof HOST_SUMMARY_TYPE;
  v: 1;
  sid: string;
  boot: string;
  seq: number;
  at: number;
  hb: boolean;
  off?: true;
  h: string;
  /** Counts before the item cap: decision, review, running. */
  c: [number, number, number];
  i: PushItem[];
}

export interface HostSummaryMeta {
  sid: string;
  boot: string;
  seq: number;
  at: number;
  hb: boolean;
  off?: boolean;
  h: string;
}

const PUSH_GROUP: Record<StatusGroup, PushGroup> = { decision: "d", review: "r", running: "n" };

export function toHostSummary(snapshot: StatusSnapshot, meta: HostSummaryMeta): HostSummaryV1 {
  const hostEntry = snapshot.hostList?.find((host) => host.serverId === meta.sid);
  const counts = hostEntry?.counts ?? snapshot.counts;
  const items: PushItem[] = snapshot.items
    .filter((item) => item.serverId === meta.sid)
    .slice(0, MAX_PUSH_ITEMS)
    .map((item) => ({
      a: item.agentId,
      g: PUSH_GROUP[item.group],
      k: item.kind,
      ti: truncate(item.title, PUSH_MAX_TITLE),
      p: truncate(item.project, PUSH_MAX_PROJECT),
      d: truncate(item.detail, PUSH_MAX_DETAIL),
      s: item.since,
    }));
  const summary: HostSummaryV1 = {
    t: HOST_SUMMARY_TYPE,
    v: 1,
    sid: meta.sid,
    boot: meta.boot,
    seq: meta.seq,
    at: meta.at,
    hb: meta.hb,
    h: truncate(meta.h, PUSH_MAX_HOST),
    c: [counts.decision, counts.review, counts.running],
    i: items,
  };
  if (meta.off) summary.off = true;
  return summary;
}

/** What a reader would see: counts, items and whether the publisher is leaving. Not seq, at or hb. */
export function hostSummaryContentKey(summary: Pick<HostSummaryV1, "c" | "i" | "off">): string {
  return JSON.stringify([summary.c, summary.i, summary.off ?? false]);
}

export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Serializes within `maxBytes`, dropping items from the end. Counts stay whole, so the lock screen
 * still says how many more there are.
 */
export function encodeHostSummary(summary: HostSummaryV1, maxBytes = MAX_BODY_BYTES): string {
  const items = [...summary.i];
  for (;;) {
    const body = JSON.stringify({ ...summary, i: items });
    if (utf8Length(body) <= maxBytes) return body;
    if (items.length === 0) {
      throw new RangeError(`host summary envelope exceeds ${maxBytes} bytes without items`);
    }
    items.pop();
  }
}
