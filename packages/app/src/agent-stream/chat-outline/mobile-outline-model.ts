import { textFieldsMatchClass } from "@getpaseo/protocol/search/text-match";
import type { ChatOutlinePrompt } from "./model";

export type OutlineRow =
  | { kind: "day"; key: string; date: string }
  | { kind: "prompt"; key: string; prompt: ChatOutlinePrompt; timestamp: string };

export interface OutlineListAnchor {
  readonly key: string;
  readonly within: number;
}

export function formatOutlineTimestamp(timestamp: string): { date: string; timestamp: string } {
  const time = new Date(timestamp);
  if (!Number.isFinite(time.getTime())) return { date: "", timestamp };
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`;
  return {
    date,
    timestamp: `${date} ${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}`,
  };
}

export function filterOutlinePrompts(prompts: readonly ChatOutlinePrompt[], query: string) {
  const search = query.trim();
  if (!search) return prompts;
  return prompts.filter(
    (prompt) => textFieldsMatchClass(search, [prompt.preview], { typoTolerant: true }) !== null,
  );
}

export function buildOutlineRows(prompts: readonly ChatOutlinePrompt[]): OutlineRow[] {
  const rows: OutlineRow[] = [];
  let day = "";
  for (let i = prompts.length - 1; i >= 0; i--) {
    const prompt = prompts[i];
    const formatted = formatOutlineTimestamp(prompt.timestamp);
    if (formatted.date && day !== formatted.date) {
      day = formatted.date;
      rows.push({ kind: "day", key: `day:${day}`, date: day });
    }
    rows.push({ kind: "prompt", key: String(prompt.seq), prompt, timestamp: formatted.timestamp });
  }
  return rows;
}

export function layoutOutlineRows(rows: readonly OutlineRow[], fontScale: number) {
  const scale = Math.max(1, fontScale);
  let offset = 0;
  return rows.map((row, index) => {
    const length = Math.ceil((row.kind === "day" ? 34 : 68) * scale);
    const layout = { index, length, offset };
    offset += length;
    return layout;
  });
}

export function captureOutlineAnchor(
  rows: readonly OutlineRow[],
  layouts: ReturnType<typeof layoutOutlineRows>,
  offset: number,
): OutlineListAnchor | null {
  let low = 0;
  let high = layouts.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (layouts[middle].offset + layouts[middle].length <= offset) low = middle + 1;
    else high = middle;
  }
  const row = rows[low];
  return row ? { key: row.key, within: Math.max(0, offset - layouts[low].offset) } : null;
}

export function restoreOutlineAnchor(
  rows: readonly OutlineRow[],
  layouts: ReturnType<typeof layoutOutlineRows>,
  anchor: OutlineListAnchor | null,
): { index: number; offset: number } {
  const index = anchor === null ? -1 : rows.findIndex((row) => row.key === anchor.key);
  if (index < 0 || anchor === null) return { index: 0, offset: 0 };
  const row = layouts[index];
  return { index, offset: row.offset + Math.min(anchor.within, row.length - 1) };
}

export function getOutlineNeighborhood(
  prompts: readonly ChatOutlinePrompt[],
  current: number,
  radius: number,
) {
  const first = Math.max(0, current - radius);
  return prompts.slice(first, current + radius + 1).map((prompt, offset) => ({
    prompt,
    position: first + offset + 1,
    current: first + offset === current,
  }));
}

export function scrubOutlineIndex(start: number, distanceY: number, count: number): number {
  return Math.max(0, Math.min(count - 1, start + Math.trunc(distanceY / 36)));
}

const directions = [
  "right",
  "down-right",
  "down",
  "down-left",
  "left",
  "up-left",
  "up",
  "up-right",
] as const;
export type QuickDirection = (typeof directions)[number];

export function resolveQuickDirection(x: number, y: number): QuickDirection | null {
  if (Math.hypot(x, y) < 32) return null;
  const wedge = Math.round(Math.atan2(y, x) / (Math.PI / 4));
  return directions[(wedge + directions.length) % directions.length];
}

export function quickActionPosition(width: number) {
  // Reserve the center scroll button's radius plus a gap on the right half of the pane.
  const halfRow = 24 + 8 + 46 + 8 + 46 + 12;
  return width >= halfRow * 2 ? { inset: 54, lift: 0 } : { inset: 0, lift: 56 };
}
