import { useEffect, useMemo, useState } from "react";
import type {
  DaemonClient,
  FetchAgentTimelineCursor,
  FetchAgentTimelinePayload,
} from "@getpaseo/client/internal/daemon-client";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { planTimelineOlderFetch, planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import { getAssistantReply, type StreamItem } from "@/types/stream";
import type { ChatOutlinePrompt } from "./model";

const NO_ENTRIES: ChatOutlinePrompt[] = [];
const PREVIEW_LENGTH = 120;

function toEntry(seq: number, timestamp: string, text: string): ChatOutlinePrompt | null {
  const preview = text.replace(/\s+/g, " ").trim();
  if (!preview) return null;
  return {
    seq,
    timestamp,
    preview: preview.length > PREVIEW_LENGTH ? `${preview.slice(0, PREVIEW_LENGTH - 1)}…` : preview,
  };
}

function collectViewedEntries(
  items: readonly StreamItem[] | undefined,
  epoch: string,
): ChatOutlinePrompt[] {
  const entries: ChatOutlinePrompt[] = [];
  for (const item of items ?? []) {
    const reply = getAssistantReply(item);
    if (!reply || reply.timelineCursor?.epoch !== epoch) continue;
    const entry = toEntry(
      reply.timelineCursor.anchorSeq,
      reply.timestamp.toISOString(),
      reply.text,
    );
    if (entry) entries.push(entry);
  }
  return entries;
}

function nextOlderCursor(
  page: FetchAgentTimelinePayload,
  before: FetchAgentTimelineCursor | undefined,
) {
  const start = page.startCursor;
  if (
    !page.hasOlder ||
    !start ||
    start.epoch !== page.epoch ||
    (before && start.seq >= before.seq)
  ) {
    return undefined;
  }
  return start;
}

async function loadAssistantOutline(
  client: Pick<DaemonClient, "fetchAgentTimeline">,
  agentId: string,
  epoch: string,
  isCurrent: () => boolean,
): Promise<ChatOutlinePrompt[]> {
  const entries = new Map<number, ChatOutlinePrompt>();
  let before: FetchAgentTimelineCursor | undefined;
  while (isCurrent()) {
    const request = before ? planTimelineOlderFetch(before) : planTimelineTailFetch();
    const page = await client.fetchAgentTimeline(agentId, request);
    if (
      !isCurrent() ||
      page.error ||
      page.agentId !== agentId ||
      page.epoch !== epoch ||
      page.direction !== request.direction ||
      page.projection !== "projected" ||
      page.reset ||
      page.staleCursor ||
      page.gap
    )
      break;

    for (const { seqStart, timestamp, item } of page.entries) {
      // Whole-turn pages can overlap the newer page. Keep the entry from that page.
      if (item.type !== "assistant_message" || (before && seqStart >= before.seq)) continue;
      const entry = toEntry(seqStart, timestamp, item.text);
      if (entry) entries.set(seqStart, entry);
    }
    before = nextOlderCursor(page, before);
    if (!before) break;
  }
  return Array.from(entries.values());
}

export function useAssistantOutline({
  agentId,
  serverId,
  epoch,
  scope,
  tail,
  head,
}: {
  agentId: string;
  serverId: string;
  epoch: string | null;
  scope: string;
  tail: readonly StreamItem[];
  head: readonly StreamItem[] | undefined;
}): ChatOutlinePrompt[] {
  const [history, setHistory] = useState<{ scope: string; entries: ChatOutlinePrompt[] } | null>(
    null,
  );

  useEffect(() => {
    if (epoch === null) {
      setHistory(null);
      return;
    }
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) return;
    let current = true;
    // Read pages without applying them to the viewport or changing the reader's position.
    void loadAssistantOutline(client, agentId, epoch, () => current)
      .then((entries) => {
        if (current) setHistory({ scope, entries });
        return undefined;
      })
      .catch(() => {
        // The transcript's loaded replies remain usable on disconnect.
      });
    return () => {
      current = false;
    };
  }, [agentId, epoch, scope, serverId]);

  const tailEntries = useMemo(
    () => (epoch === null ? NO_ENTRIES : collectViewedEntries(tail, epoch)),
    [epoch, tail],
  );
  const headEntries = useMemo(
    () => (epoch === null ? NO_ENTRIES : collectViewedEntries(head, epoch)),
    [epoch, head],
  );
  const olderEntries = history?.scope === scope ? history.entries : NO_ENTRIES;
  return useMemo(() => {
    if (epoch === null) return NO_ENTRIES;
    const entries = new Map<number, ChatOutlinePrompt>();
    for (const source of [olderEntries, tailEntries, headEntries]) {
      for (const entry of source) entries.set(entry.seq, entry);
    }
    return Array.from(entries.values()).sort((left, right) => left.seq - right.seq);
  }, [epoch, headEntries, olderEntries, tailEntries]);
}
