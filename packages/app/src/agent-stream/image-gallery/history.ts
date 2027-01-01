import type {
  DaemonClient,
  FetchAgentTimelineCursor,
  FetchAgentTimelinePayload,
} from "@getpaseo/client/internal/daemon-client";
import { prepareMarkdownSource } from "@/components/markdown/source";
import { planTimelineOlderFetch, planTimelineOpenFetch } from "@/timeline/timeline-sync-plan";
import type { DaemonUploadedImageAttachment } from "@/types/stream";

export type ChatImageEntry = {
  cursor: { epoch: string; seq: number };
  identity: string;
  source:
    | { type: "upload"; image: DaemonUploadedImageAttachment }
    | { type: "markdown"; source: string };
  label: string;
};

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

// Only retain the last complete, immutable prefix per connection. Always reread
// the mutable tail, including streamed edits, before reusing older references.
const prefixes = new WeakMap<object, {
  key: string;
  entries: readonly ChatImageEntry[];
}>();

/** Publish once so intermediate pages never mount thumbnail readers. */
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
  const pages: ChatImageEntry[][] = [];
  let key = "";

  while (isCurrent()) {
    const request = before ? planTimelineOlderFetch(before) : planTimelineOpenFetch();
    let page: FetchAgentTimelinePayload;
    try {
      page = await client.fetchAgentTimeline(agentId, request);
    } catch (error) {
      if (isCurrent()) throw error;
      return;
    }
    if (!isCurrent()) return;
    if (page.error) throw new Error(page.error);
    if (
      page.agentId !== agentId ||
      page.direction !== request.direction ||
      page.projection !== "projected" ||
      page.epoch !== epoch ||
      page.reset ||
      page.staleCursor ||
      page.gap
    ) {
      return;
    }

    const { startCursor: start, endCursor: end, window } = page;
    if (!start || !end) {
      if (!before && !start && !end && !page.hasOlder && !page.entries.length) onEntries([]);
      return;
    }
    if (
      start.epoch !== epoch ||
      end.epoch !== epoch ||
      start.seq < window.minSeq ||
      end.seq > window.maxSeq ||
      start.seq > end.seq ||
      (before && (start.seq >= before.seq || end.seq < before.seq - 1))
    ) {
      return;
    }

    const older: ChatImageEntry[] = [];
    for (const row of page.entries) {
      if (row.seqStart < start.seq || row.seqStart > end.seq) return;
      // Whole-turn pages may overlap. The already published side owns those anchors.
      if (before && row.seqStart >= before.seq) continue;
      appendRowImages(older, row, epoch, workspaceRoot);
    }
    older.sort((a, b) => a.cursor.seq - b.cursor.seq);
    if (!before) {
      key = JSON.stringify([agentId, epoch, workspaceRoot, window.minSeq, start.seq]);
      const cached = prefixes.get(client);
      if (page.hasOlder && cached?.key === key) {
        onEntries(cached.entries.concat(older));
        return;
      }
    }
    pages.push(older);
    if (!page.hasOlder) {
      const tail = pages.shift()!;
      const prefix = pages.reverse().flat();
      if (before) prefixes.set(client, { key, entries: prefix });
      else prefixes.delete(client);
      onEntries(prefix.concat(tail));
      return;
    }
    before = start;
  }
}
