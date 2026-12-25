// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamItem } from "@/types/stream";
import type { StreamViewportHandle } from "../strategy";
import { useChatOutline } from "./use-chat-outline";
import { ChatOutlineRail } from "./rail.web";

const runtime = vi.hoisted(() => ({
  listAgentTimelinePrompts: vi.fn(),
  readPage: vi.fn(),
  loadJump: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => ({
      listAgentTimelinePrompts: runtime.listAgentTimelinePrompts,
      fetchAgentTimeline: runtime.readPage,
    }),
    fetchAgentTimeline: runtime.loadJump,
  }),
}));

const epoch = "delegated-history";
const timestamp = "2026-12-09T00:00:00.000Z";
const older = { seq: 5, timestamp, preview: "Earlier reply" };
const newer = { seq: 65, timestamp, preview: "Latest reply" };
const prompt = { seq: 75, timestamp, preview: "First user prompt" };

function entry(seqStart: number, type: string, text: string) {
  return { seqStart, timestamp, item: { type, text } };
}

function page(direction: "tail" | "before", start: number, entries: ReturnType<typeof entry>[]) {
  return {
    agentId: "delegate",
    epoch,
    direction,
    projection: "projected",
    startCursor: { epoch, seq: start },
    hasOlder: direction === "tail",
    entries,
  };
}

function renderOutline() {
  const scrollToMessage = vi.fn();
  const viewportRef = createRef<StreamViewportHandle>();
  viewportRef.current = { scrollToMessage } as unknown as StreamViewportHandle;
  const initialProps = {
    agentId: "delegate",
    rewindSeq: null as number | null,
    tail: [] as StreamItem[],
  };
  const hook = renderHook(
    (props) =>
      useChatOutline({
        ...props,
        serverId: "host",
        timelineEpoch: epoch,
        enabled: true,
        head: undefined,
        viewportRef,
        onJumpError: vi.fn(),
      }),
    { initialProps },
  );
  return { ...hook, initialProps, scrollToMessage };
}

describe("assistant-only chat outline", () => {
  afterEach(cleanup);
  beforeEach(() => {
    vi.resetAllMocks();
    runtime.listAgentTimelinePrompts.mockResolvedValue({ epoch, prompts: [] });
    runtime.loadJump.mockResolvedValue(undefined);
  });

  it("opens an older response from the web outline", async () => {
    runtime.readPage.mockResolvedValue({
      ...page("tail", 1, [
        entry(5, "assistant_message", "Earlier reply"),
        entry(65, "assistant_message", "Latest reply"),
      ]),
      hasOlder: false,
    });
    function DelegatedOutline() {
      const outline = useChatOutline({
        agentId: "delegate",
        serverId: "host",
        timelineEpoch: epoch,
        tail: [],
        head: undefined,
        enabled: true,
        viewportRef: { current: null },
        onJumpError: vi.fn(),
      });
      return outline.prompts.length >= 2 ? (
        <ChatOutlineRail {...outline} onJumpToPrompt={outline.jumpToPrompt} />
      ) : null;
    }
    render(<DelegatedOutline />);
    fireEvent.click(await screen.findByRole("tab", { name: "1 of 2: Earlier reply" }));
    expect(runtime.loadJump).toHaveBeenCalledExactlyOnceWith(
      "host",
      "delegate",
      expect.objectContaining({ mergeWindow: true }),
    );
  });

  it("indexes old replies and jumps to their anchored messages", async () => {
    runtime.readPage
      .mockResolvedValueOnce(page("tail", 50, [entry(65, "assistant_message", "Latest reply")]))
      .mockResolvedValueOnce(
        page("before", 1, [
          entry(4, "assistant_message", "  \n "),
          entry(5, "assistant_message", " Earlier   reply "),
          entry(12, "tool_call", "ignore tools"),
          entry(65, "assistant_message", "ignore overlap"),
        ]),
      );
    const { result, rerender, initialProps, scrollToMessage } = renderOutline();

    await waitFor(() => expect(result.current.prompts).toEqual([older, newer]));
    expect(runtime.readPage).toHaveBeenLastCalledWith(
      "delegate",
      expect.objectContaining({ direction: "before", cursor: { epoch, seq: 50 } }),
    );
    act(() => result.current.jumpToPrompt(older.seq));
    expect(runtime.loadJump).toHaveBeenCalledWith(
      "host",
      "delegate",
      expect.objectContaining({ mergeWindow: true }),
    );
    rerender({
      ...initialProps,
      tail: [
        {
          id: "old-reply",
          kind: "assistant_message",
          text: "Earlier reply",
          timestamp: new Date(timestamp),
          timelineCursor: { epoch, seq: 9, anchorSeq: older.seq },
        },
      ],
    });
    await waitFor(() => expect(scrollToMessage).toHaveBeenCalledWith("old-reply"));
  });

  it("waits for a successful empty prompt index, then returns to the prompt index on the first user message", async () => {
    runtime.readPage.mockResolvedValue({ ...page("tail", 50, []), hasOlder: false });
    const { result, rerender, initialProps } = renderOutline();
    expect(runtime.readPage).not.toHaveBeenCalled();
    await waitFor(() => expect(runtime.readPage).toHaveBeenCalledTimes(1));
    expect(result.current.prompts).toEqual([]);

    rerender({
      ...initialProps,
      tail: [
        {
          id: "reply",
          kind: "assistant_message",
          text: "Latest reply",
          timestamp: new Date(timestamp),
          timelineCursor: { epoch, seq: newer.seq, anchorSeq: newer.seq },
        },
      ],
    });
    expect(result.current.prompts).toEqual([newer]);

    runtime.listAgentTimelinePrompts.mockResolvedValueOnce({ epoch, prompts: [prompt] });
    rerender({
      ...initialProps,
      tail: [
        {
          id: "first-user-message",
          kind: "user_message",
          text: prompt.preview,
          timestamp: new Date(timestamp),
          timelineCursor: { epoch, seq: prompt.seq, anchorSeq: prompt.seq },
        },
      ],
    });
    await waitFor(() => expect(result.current.prompts).toEqual([prompt]));
    expect(runtime.readPage).toHaveBeenCalledTimes(1);
  });

  it("uses existing user prompts without requesting response pages", async () => {
    runtime.listAgentTimelinePrompts.mockResolvedValue({
      epoch,
      prompts: [prompt, { ...prompt, seq: 90 }],
    });
    const { result } = renderOutline();
    await waitFor(() => expect(result.current.prompts).toHaveLength(2));
    expect(runtime.readPage).not.toHaveBeenCalled();
  });

  it.each(["rewind", "chat switch"])(
    "ignores in-flight response pages after a %s",
    async (change) => {
      let deliver!: (value: ReturnType<typeof page>) => void;
      runtime.readPage
        .mockReturnValueOnce(
          new Promise((resolve) => {
            deliver = resolve;
          }),
        )
        .mockResolvedValueOnce({ ...page("tail", 1, []), hasOlder: false });
      const { result, rerender, initialProps } = renderOutline();
      await waitFor(() => expect(runtime.readPage).toHaveBeenCalledTimes(1));

      rerender(
        change === "rewind"
          ? { ...initialProps, rewindSeq: 90 }
          : { ...initialProps, agentId: "another-chat" },
      );
      await waitFor(() => expect(runtime.readPage).toHaveBeenCalledTimes(2));
      await act(async () =>
        deliver(page("tail", 50, [entry(65, "assistant_message", "Stale reply")])),
      );

      expect(runtime.readPage).toHaveBeenCalledTimes(2);
      expect(result.current.prompts).toEqual([]);
    },
  );
});
