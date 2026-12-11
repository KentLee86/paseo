// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Fragment } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useChatOutline } from "./use-chat-outline";
import { createActivePromptPublisher } from "./model";
import { ChatOutlineRail } from "./rail.js";

const { platform } = vi.hoisted(() => ({ platform: { OS: "android" } }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => ({
      listAgentTimelinePrompts: async () => ({ epoch: "delegate", prompts: [] }),
      fetchAgentTimeline: async () => ({
        agentId: "delegate",
        epoch: "delegate",
        direction: "tail",
        projection: "projected",
        entries: [
          {
            seqStart: 9,
            timestamp: "2026-12-09T00:00:00.000Z",
            item: { type: "assistant_message", text: "Delegated reply" },
          },
        ],
      }),
    }),
  }),
}));
vi.mock("react-native", async (importOriginal) => {
  const native = await importOriginal<typeof import("react-native")>();
  return {
    ...native,
    Platform: {
      ...native.Platform,
      get OS() {
        return platform.OS;
      },
    },
  };
});
vi.mock("@/panels/pane-context", () => ({ useOptionalPaneContext: () => null }));
vi.mock("@/window-layout", () => ({ WindowSafeArea: Fragment }));
vi.mock("./mobile-quick-actions", () => ({ MobileQuickActions: () => null }));
vi.mock("react-native-gesture-handler", () => {
  const pan = {
    maxPointers: () => pan,
    activeOffsetY: () => pan,
    failOffsetX: () => pan,
    runOnJS: () => pan,
    onStart: () => pan,
    onUpdate: () => pan,
    onFinalize: () => pan,
  };
  return { Gesture: { Pan: () => pan }, GestureDetector: Fragment };
});

const prompts = [{ seq: 1, timestamp: "2026-12-05T00:00:00Z", preview: "Earlier prompt" }];

describe("native chat outline entry point", () => {
  afterEach(cleanup);

  it("opens a delegated chat's response from the single Android floating button", async () => {
    platform.OS = "android";
    const onJump = vi.fn();
    function DelegatedOutline() {
      const outline = useChatOutline({
        agentId: "delegate",
        serverId: "host",
        timelineEpoch: "delegate",
        tail: [],
        head: undefined,
        enabled: true,
        viewportRef: { current: null },
        onJumpError: vi.fn(),
      });
      return <ChatOutlineRail {...outline} bottomOffset={80} onJumpToPrompt={onJump} />;
    }
    render(<DelegatedOutline />);
    fireEvent.click(await screen.findByTestId("mobile-chat-outline-scrub"));
    expect(screen.queryByTestId("mobile-chat-outline-open")).toBeNull();
    fireEvent.click(screen.getByText("Delegated reply"));
    expect(onJump).toHaveBeenCalledExactlyOnceWith(9);
  });

  it.each([
    ["android", 80, "mobile-chat-outline-scrub", "mobile-chat-outline-open"],
    ["android", undefined, "mobile-chat-outline-open", "mobile-chat-outline-scrub"],
    ["ios", 80, "mobile-chat-outline-open", "mobile-chat-outline-scrub"],
  ] as const)(
    "opens the outline from just one button on %s with bottom offset %s",
    (os, bottomOffset, visible, hidden) => {
      platform.OS = os;
      render(
        <ChatOutlineRail
          activePrompt={createActivePromptPublisher()}
          prompts={prompts}
          onJumpToPrompt={vi.fn()}
          bottomOffset={bottomOffset}
        />,
      );

      expect(screen.queryByTestId(hidden)).toBeNull();
      fireEvent.click(screen.getByTestId(visible));
      expect(screen.getByText("Earlier prompt")).toBeTruthy();
    },
  );
});
