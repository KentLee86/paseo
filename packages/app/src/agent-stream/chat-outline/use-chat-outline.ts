import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AgentTimelinePromptIndexPayload } from "@getpaseo/client/internal/daemon-client";
import { useStableEvent } from "@/hooks/use-stable-event";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { planTimelinePromptJump } from "@/timeline/timeline-sync-plan";
import { getStreamItemMessageId, type StreamItem } from "@/types/stream";
import type { StreamViewportHandle } from "../strategy";
import {
  createActivePromptPublisher,
  resolveActivePromptSeq,
  shouldAcceptPromptIndexEpoch,
  type ActivePromptSource,
  type ChatOutlinePrompt,
} from "./model";
import { useAssistantOutline } from "./use-assistant-outline";

const NO_STREAM_ITEMS: StreamItem[] = [];

interface TimelineRowCursor {
  epoch: string;
  seq: number;
}

interface PendingTimelineJump {
  requestId: number;
  cursor: TimelineRowCursor;
  fetchSettled: boolean;
}

export interface UseChatOutlineInput {
  agentId: string;
  serverId: string;
  timelineEpoch: string | null;
  rewindSeq?: number | null;
  assistantOutlineEnabled?: boolean;
  tail: StreamItem[];
  head: StreamItem[] | undefined;
  enabled: boolean;
  viewportRef: RefObject<StreamViewportHandle | null>;
  onJumpError: () => void;
  // Message ids of the history the viewport has mounted. Live head messages are always mounted.
  mountedHistoryMessageIds?: ReadonlySet<string>;
  revealLoadedMessage?: (messageId: string) => boolean;
}

export interface ChatOutline {
  prompts: ChatOutlinePrompt[];
  activePrompt: ActivePromptSource;
  jumpToPrompt: (seq: number) => void;
  jumpToTimelineRow: (cursor: TimelineRowCursor) => void;
  reportReadingPosition: (seq: number | null) => void;
}

function latestPromptSeqIn(items: StreamItem[], timelineEpoch: string | null): number {
  let latest = -1;
  for (const item of items) {
    if (item.kind === "user_message" && item.timelineCursor?.epoch === timelineEpoch) {
      latest = Math.max(latest, item.timelineCursor.seq);
    }
  }
  return latest;
}

function findLoadedItem(
  tail: StreamItem[],
  head: StreamItem[],
  cursor: TimelineRowCursor,
): StreamItem | undefined {
  const matches = (item: StreamItem) =>
    item.timelineCursor?.epoch === cursor.epoch &&
    (item.timelineCursor.seq === cursor.seq || item.timelineCursor.anchorSeq === cursor.seq);
  return tail.find(matches) ?? head.find(matches);
}

export function useChatOutline({
  agentId,
  serverId,
  timelineEpoch,
  tail,
  head,
  enabled,
  rewindSeq = null,
  assistantOutlineEnabled = enabled,
  viewportRef,
  onJumpError,
  mountedHistoryMessageIds,
  revealLoadedMessage,
}: UseChatOutlineInput): ChatOutline {
  const scope = JSON.stringify([serverId, agentId, timelineEpoch, rewindSeq]);
  const [indexResult, setIndex] = useState<{
    scope: string;
    payload: AgentTimelinePromptIndexPayload;
  } | null>(null);
  const index = enabled && indexResult?.scope === scope ? indexResult.payload : null;
  const [pendingJump, setPendingJump] = useState<PendingTimelineJump | null>(null);
  const [activePrompt] = useState(createActivePromptPublisher);
  const readingSeqRef = useRef<number | null>(null);
  const nextJumpRequestIdRef = useRef(0);
  const nextIndexRequestIdRef = useRef(0);
  // A disabled outline need not scan the timeline on every delta. Cursor jumps can still
  // address it directly, for example from an image viewer.
  const indexedTail = enabled ? tail : NO_STREAM_ITEMS;
  const loadedHead = head ?? NO_STREAM_ITEMS;

  // The viewed timeline already owns live delivery and reconnect catch-up. Its complete
  // loaded items (including rows outside the mounted window) invalidate the prompt index.
  // Only the head changes per streamed delta, so the tail's contribution is memoized.
  const tailPromptSeq = useMemo(
    () => latestPromptSeqIn(indexedTail, timelineEpoch),
    [indexedTail, timelineEpoch],
  );
  const latestPromptSeq = enabled
    ? Math.max(tailPromptSeq, latestPromptSeqIn(loadedHead, timelineEpoch))
    : -1;

  const assistantEntries = useAssistantOutline({
    agentId,
    serverId,
    epoch:
      assistantOutlineEnabled && index?.prompts.length === 0 && latestPromptSeq < 0
        ? timelineEpoch
        : null,
    scope,
    tail,
    head,
  });
  const prompts = index?.prompts.length ? index.prompts : assistantEntries;

  // Only a timeline the daemon has served can be indexed. A draft's optimistic stream has no
  // epoch, and its id names no agent the daemon knows.
  useEffect(() => {
    if (!enabled || timelineEpoch === null) {
      setIndex(null);
      return;
    }
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) return;
    let active = true;
    const refresh = () => {
      const requestId = ++nextIndexRequestIdRef.current;
      void client
        .listAgentTimelinePrompts(agentId)
        .then((payload) => {
          if (
            active &&
            requestId === nextIndexRequestIdRef.current &&
            shouldAcceptPromptIndexEpoch(timelineEpoch, payload.epoch)
          ) {
            setIndex({ scope, payload });
          }
          return undefined;
        })
        .catch(() => undefined);
    };
    refresh();
    return () => {
      active = false;
    };
  }, [agentId, enabled, serverId, timelineEpoch, latestPromptSeq, scope]);

  // The transcript resolves display rows (including Markdown blocks and plugin cards) to
  // timeline positions. The outline uses the complete index, including unloaded prompts.
  const publishActivePrompt = useStableEvent(() => {
    activePrompt.publish(resolveActivePromptSeq(prompts, readingSeqRef.current));
  });

  const reportReadingPosition = useStableEvent((seq: number | null) => {
    readingSeqRef.current = seq;
    publishActivePrompt();
  });

  useLayoutEffect(() => {
    setPendingJump(null);
    readingSeqRef.current = null;
    activePrompt.publish(null);
    return () => {
      nextJumpRequestIdRef.current += 1;
    };
  }, [activePrompt, scope]);

  // The transcript reports its reading position long before the index arrives, and a reader
  // who never scrolls would otherwise sit on an unmarked rail.
  useEffect(() => {
    publishActivePrompt();
  }, [prompts, publishActivePrompt]);

  useEffect(() => {
    if (
      pendingJump === null ||
      pendingJump.requestId !== nextJumpRequestIdRef.current ||
      pendingJump.cursor.epoch !== timelineEpoch
    ) {
      return;
    }
    const target = findLoadedItem(tail, loadedHead, pendingJump.cursor);
    if (target) {
      const messageId = getStreamItemMessageId(target);
      const isMounted =
        mountedHistoryMessageIds === undefined ||
        mountedHistoryMessageIds.has(messageId) ||
        loadedHead.includes(target);
      if (!isMounted) {
        revealLoadedMessage?.(messageId);
        return;
      }
      viewportRef.current?.scrollToMessage?.(messageId);
    } else if (!pendingJump.fetchSettled) {
      return;
    }
    setPendingJump(null);
  }, [
    loadedHead,
    mountedHistoryMessageIds,
    pendingJump,
    revealLoadedMessage,
    tail,
    timelineEpoch,
    viewportRef,
  ]);

  const jumpToTimelineRow = useStableEvent((cursor: TimelineRowCursor) => {
    if (cursor.epoch !== timelineEpoch) return;
    const requestId = ++nextJumpRequestIdRef.current;
    const loaded = findLoadedItem(tail, loadedHead, cursor);
    if (loaded) {
      const messageId = getStreamItemMessageId(loaded);
      const revealed = revealLoadedMessage?.(messageId);
      const isMounted =
        mountedHistoryMessageIds === undefined ||
        mountedHistoryMessageIds.has(messageId) ||
        loadedHead.includes(loaded);
      if (revealed || !isMounted) {
        setPendingJump({ requestId, cursor, fetchSettled: true });
        return;
      }
      setPendingJump(null);
      viewportRef.current?.scrollToMessage?.(messageId);
      return;
    }
    setPendingJump({ requestId, cursor, fetchSettled: false });
    void getHostRuntimeStore()
      .fetchAgentTimeline(serverId, agentId, planTimelinePromptJump(cursor))
      .catch((error: unknown) => {
        if (requestId !== nextJumpRequestIdRef.current) return;
        console.warn("Failed to load a timeline jump window", error);
        onJumpError();
      })
      .finally(() => {
        if (requestId !== nextJumpRequestIdRef.current) return;
        setPendingJump((current) => {
          if (current?.requestId !== requestId) return current;
          return { ...current, fetchSettled: true };
        });
      });
  });

  const jumpToPrompt = useStableEvent((seq: number) => {
    if (enabled && index) jumpToTimelineRow({ epoch: index.epoch, seq });
  });

  return { prompts, activePrompt, jumpToPrompt, jumpToTimelineRow, reportReadingPosition };
}
