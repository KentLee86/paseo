import type { ChatVisit } from "./history";
import type { StreamItem } from "@/types/stream";

export const recentLimit = 30;
export function visitKey(visit: ChatVisit) {
  return JSON.stringify([visit.serverId, visit.agentId]);
}
export function combineVisits(
  first: readonly ChatVisit[],
  older: readonly ChatVisit[]
) {
  const seen = new Set<string>();
  const result: ChatVisit[] = [];
  for (const visit of [...first, ...older]) {
    const key = visitKey(visit);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(visit);
    if (result.length === recentLimit) break;
  }
  return result;
}
export function restoreVisits(json: string | null): ChatVisit[] {
  if (!json) return [];
  try {
    const data = JSON.parse(json);
    if (!Array.isArray(data)) return [];
    return combineVisits(
      [],
      data.flatMap((value) => {
        const { serverId, workspaceId, agentId } = value ?? {};
        if (
          ![serverId, workspaceId, agentId].every(
            (id) => typeof id === "string" && id.trim()
          )
        )
          return [];
        return [{ serverId, workspaceId, agentId }];
      })
    );
  } catch {
    return [];
  }
}
export interface PreviewLine {
  text: string;
  time: number;
}
export interface Snippets {
  sent?: PreviewLine;
  reply?: PreviewLine;
}

export function line(text: string, time: number): PreviewLine {
  // Keep link labels rather than file paths or embedded data in the small preview.
  const trimmed = text
    .slice(0, 1024)
    .replace(
      /(!?)\[([^\]\n]*)\]\((?:\\.|[^)\\])*(?:\)|$)/g,
      (_, image, label) => (image ? "▧ " + label : label)
    )
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(trimmed);
  return {
    text: chars.length > 120 ? chars.slice(0, 119).join("") + "…" : trimmed,
    time,
  };
}
export function localSnippets(
  items: readonly StreamItem[] | undefined
): Snippets {
  const result: Snippets = {};
  if (!items) return result;
  for (let i = items.length - 1; i >= 0; i--) {
    const raw = items[i];
    const item = raw.kind === "plugin" ? raw.source : raw;
    if (item?.kind === "user_message" && !item.sender && !result.sent)
      result.sent = line(item.text, item.timestamp.getTime());
    if (item?.kind === "assistant_message" && !result.reply && item.text.trim())
      result.reply = line(item.text, item.timestamp.getTime());
    if (result.sent && result.reply) break;
  }
  return result;
}
function newer(a?: PreviewLine, b?: PreviewLine) {
  if (!a) return b;
  if (!b || b.time < a.time || (a.time === b.time && a.text === b.text))
    return a;
  return b;
}
export function mergeSnippets(
  previous: Snippets,
  incoming: Snippets
): Snippets {
  const sent = newer(previous.sent, incoming.sent);
  const reply = newer(previous.reply, incoming.reply);
  return sent === previous.sent && reply === previous.reply
    ? previous
    : { sent, reply };
}
export const recentInset = 54;

export function scrollArrowPosition(width: number) {
  // Center the arrow unless it would be within 8dp of the leftmost control.
  const reserved = 12 + recentInset + 42 + 8;
  if (width < reserved + 48) return { right: 0, lift: 56 };
  return { right: 0, lift: width < 2 * (reserved + 24) ? 56 : 0 };
}

export function recentIndex(translationY: number, count: number) {
  return Math.max(0, Math.min(count - 1, Math.trunc(-translationY / 36)));
}

/** Message time, not visit time. Avoid showing a fabricated time for empty chats. */
export function recentMessageTime(
  snippets: Snippets | undefined,
  now = new Date()
) {
  const latest = Math.max(
    ...[snippets?.sent?.time, snippets?.reply?.time].filter(
      (time): time is number =>
        typeof time === "number" && Number.isFinite(time)
    )
  );
  const date = new Date(latest);
  if (!Number.isFinite(date.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const clock = pad(date.getHours()) + ":" + pad(date.getMinutes());
  if (date.toDateString() === now.toDateString()) return clock;
  const day = pad(date.getMonth() + 1) + "." + pad(date.getDate());
  return date.getFullYear() === now.getFullYear()
    ? day + " " + clock
    : date.getFullYear() + "." + day;
}

export function recentPreviewRadius(space: number, fontScale: number) {
  return space >= 440 * Math.max(1, fontScale) ? 1 : 0;
}

export function chatTailClearance(existing: number, bottom: number) {
  return Math.max(existing, bottom + 46 + 8);
}
