import type {
  DaemonClient,
  FetchAgentTimelineCursor,
  FetchAgentTimelinePayload,
} from "@getpaseo/client/internal/daemon-client";
import { prepareMarkdownSource } from "@/components/markdown/source";
import { planTimelineOlderFetch, planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import type { DaemonUploadedImageAttachment } from "@/types/stream";

export interface ChatImageEntry {
  cursor: { epoch: string; seq: number };
  identity: string;
  source:
    | { type: "upload"; image: DaemonUploadedImageAttachment }
    | { type: "markdown"; source: string };
  label: string;
}

type TimelineEntry = FetchAgentTimelinePayload["entries"][number];

function appendRowImages(
  images: ChatImageEntry[],
  { item, seqStart }: TimelineEntry,
  epoch: string,
  workspaceRoot: string,
) {
  if (item.type === "user_message" && item.images?.length) {
    const cursor = { epoch, seq: seqStart };
    const seen = new Set<string>();
    for (const image of item.images) {
      if (seen.has(image.id)) continue;
      seen.add(image.id);
      images.push({
        cursor,
        identity: image.id,
        source: { type: "upload", image: { ...image, storageType: "daemon-upload" } },
        label: image.fileName || "Image",
      });
    }
  } else if (item.type === "assistant_message") {
    const prepared = prepareMarkdownSource(item.text, workspaceRoot);
    if (!prepared.images.length) return;
    const cursor = { epoch, seq: seqStart };
    const seen = new Set<string>();
    for (const { source, alt } of prepared.images) {
      if (seen.has(source)) continue;
      seen.add(source);
      images.push({
        cursor,
        identity: source,
        source: { type: "markdown", source },
        label: alt.trim() || "Image",
      });
    }
  }
}

function invalidPage(
  page: FetchAgentTimelinePayload,
  agentId: string,
  epoch: string,
  direction: string,
) {
  return (
    page.agentId !== agentId ||
    page.direction !== direction ||
    page.projection !== "projected" ||
    page.epoch !== epoch ||
    page.reset ||
    page.staleCursor ||
    page.gap
  );
}

function galleryRange(
  page: FetchAgentTimelinePayload,
  agentId: string,
  epoch: string,
  direction: string,
  before: FetchAgentTimelineCursor | undefined,
) {
  if (invalidPage(page, agentId, epoch, direction)) return null;
  const { startCursor: start, endCursor: end, window } = page;
  if (!start || !end) {
    return !before && !start && !end && !page.hasOlder && !page.entries.length ? "empty" : null;
  }
  if (
    start.epoch !== epoch ||
    end.epoch !== epoch ||
    start.seq < window.minSeq ||
    end.seq > window.maxSeq ||
    start.seq > end.seq ||
    (before && (start.seq >= before.seq || end.seq < before.seq - 1))
  )
    return null;
  return { start, end };
}

/** Publish cumulative, oldest-first snapshots without mutating earlier snapshots. */
export async function loadChatImageHistory(input: {
  client: Pick<DaemonClient, "fetchAgentTimeline">;
  agentId: string;
  epoch: string;
  workspaceRoot: string;
  isCurrent: () => boolean;
  onEntries: (entries: readonly ChatImageEntry[]) => void;
}): Promise<void> {
  const { client, agentId, epoch, workspaceRoot, isCurrent, onEntries } = input;
  let before: FetchAgentTimelineCursor | undefined;
  let entries: readonly ChatImageEntry[] = [];

  while (isCurrent()) {
    const request = before ? planTimelineOlderFetch(before) : planTimelineTailFetch();
    let page: FetchAgentTimelinePayload;
    try {
      page = await client.fetchAgentTimeline(agentId, request);
    } catch (error) {
      if (isCurrent()) throw error;
      return;
    }
    if (!isCurrent()) return;
    if (page.error) throw new Error(page.error);
    const range = galleryRange(page, agentId, epoch, request.direction, before);
    if (!range) return;
    if (range === "empty") {
      onEntries(entries);
      return;
    }
    const { start, end } = range;

    const older: ChatImageEntry[] = [];
    for (const row of page.entries) {
      if (row.seqStart < start.seq || row.seqStart > end.seq) return;
      // Whole-turn pages may overlap. The already published side owns those anchors.
      if (before && row.seqStart >= before.seq) continue;
      appendRowImages(older, row, epoch, workspaceRoot);
    }
    if (older.length) {
      older.sort((a, b) => a.cursor.seq - b.cursor.seq);
      entries = entries.length ? older.concat(entries) : older;
    }
    onEntries(entries);
    if (!page.hasOlder) return;
    before = start;
  }
}
