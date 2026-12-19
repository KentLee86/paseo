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

const pageTimeout = 12_000;

// Ask for the selected row and its predecessors if the user opened a much older photo.
// The normal scan still owns the final index and cache.
async function nearby(input: Parameters<typeof loadChatImageHistory>[0], seq: number) {
  const { agentId, epoch, client, workspaceRoot } = input;
  const page = await client.fetchAgentTimeline(agentId, {
    ...planTimelineOlderFetch({ epoch, seq: seq + 1 }), timeout: pageTimeout,
  });
  if (!input.isCurrent() || page.error || page.agentId !== agentId || page.epoch !== epoch ||
      page.direction !== "before" || page.projection !== "projected" || page.staleCursor ||
      page.gap || page.reset || page.startCursor?.epoch !== epoch || page.endCursor?.epoch !== epoch ||
      page.endCursor.seq < seq || page.startCursor.seq > seq) return [];
  const images: ChatImageEntry[] = [];
  for (const row of page.entries) {
    if (row.seqStart >= page.startCursor.seq && row.seqStart <= seq) {
      appendRowImages(images, row, epoch, workspaceRoot);
    }
  }
  return images.sort((a, b) => a.cursor.seq - b.cursor.seq);
}


export async function loadChatImageHistory(input: {
  client: Pick<DaemonClient, "fetchAgentTimeline">;
  agentId: string;
  epoch: string;
  workspaceRoot: string;
  isCurrent: () => boolean;
  focusSeq?: number;
  onEntries: (entries: readonly ChatImageEntry[]) => void;
}): Promise<void> {
  const { client, agentId, epoch, workspaceRoot, isCurrent, onEntries } = input;
  let before: FetchAgentTimelineCursor | undefined;
  const pages: ChatImageEntry[][] = [];
  let key = "";
  let shown = 0;
  const { focusSeq } = input;

  while (isCurrent()) {
    const request = before ? planTimelineOlderFetch(before) : planTimelineOpenFetch();
    let page: FetchAgentTimelinePayload;
    try {
      page = await client.fetchAgentTimeline(agentId, {
        ...request,
        timeout: pageTimeout,
        // Reduce round trips for long chats without widening the thumbnail batch.
        limit: before ? 160 : request.limit,
      });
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
    if (focusSeq !== undefined && shown < 10) {
      if (!before && focusSeq < start.seq && focusSeq >= window.minSeq) {
        const local = await nearby(input, focusSeq).catch(() => []);
        if (!isCurrent()) return;
        if (local.length > 1) {
          onEntries(local);
          shown = local.length;
        }
      } else if (start.seq <= focusSeq && older.length) {
        const partial = pages.slice().reverse().flat();
        const available = partial.filter(entry => entry.cursor.seq <= focusSeq).length;
        if (available > shown && available >= 2) {
          onEntries(partial);
          shown = available;
        }
      }
    }
    before = start;
  }
}
