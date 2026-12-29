// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Fragment, type PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useChatOutline } from "./use-chat-outline";
import { createActivePromptPublisher } from "./model";
import { MobileQuickActions } from "./mobile-quick-actions";
import { useQuickBindings } from "@/quick-actions/preferences";
import { defaults, directions, insertPhraseAction } from "@/quick-actions/model";
import { ChatOutlineRail } from "./rail.js";

const { platform, gestures, selectionAsync } = vi.hoisted(() => ({
  platform: { OS: "android" },
  gestures: {
    begin: () => {},
    start: (_: { translationY: number }) => {},
    update: (_: { translationY: number }) => {},
    finalize: (_: unknown, _success: boolean) => {},
  },
  selectionAsync: vi.fn(async () => {}),
}));
vi.mock("expo-haptics", () => ({ selectionAsync }));
vi.mock("@/constants/touch-timing", () => ({ supportsTouchHaptics: true }));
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
    useWindowDimensions: () => ({ width: 392, height: 850, scale: 2.75, fontScale: 1 }),
    Platform: {
      ...native.Platform,
      get OS() {
        return platform.OS;
      },
    },
  };
});
const dispatch = vi.hoisted(() => vi.fn(() => true));
vi.mock("@/quick-actions/recent-chats", () => ({ RecentChats: () => null }));
vi.mock("@/quick-actions/catalog", () => ({
  useQuickCatalog: () => ({ actions: { dispatch }, describe: (id: string) => ({ label: id }) }),
}));
vi.mock("@/contexts/toast-context", () => ({ useOptionalToast: () => null }));
const pane = vi.hoisted(() => vi.fn<() => unknown>(() => null));
vi.mock("@/panels/pane-context", () => ({ useOptionalPaneContext: pane }));
vi.mock("@/window-layout", () => ({ WindowSafeArea: Fragment }));

vi.mock("react-native-gesture-handler", () => {
  const pan = {
    minDistance: () => pan,
    maxPointers: () => pan,
    activeOffsetY: () => pan,
    failOffsetX: () => pan,
    runOnJS: () => pan,
    onBegin: (run: typeof gestures.begin) => {
      gestures.begin = run;
      return pan;
    },
    onStart: (run: typeof gestures.start) => {
      gestures.start = run;
      return pan;
    },
    onUpdate: (run: typeof gestures.update) => {
      gestures.update = run;
      return pan;
    },
    onFinalize: (run: typeof gestures.finalize) => {
      gestures.finalize = run;
      return pan;
    },
  };
  return {
    Gesture: { Pan: () => pan },
    GestureDetector: ({ children }: PropsWithChildren) => children,
    GestureHandlerRootView: ({ children }: PropsWithChildren) => children,
  };
});

const prompts = [{ seq: 1, timestamp: "2026-12-05T00:00:00Z", preview: "Earlier prompt" }];

describe("native chat outline entry point", () => {
  afterEach(cleanup);

  it("closes the quick menu with X without firing an action", () => {
    const create = vi.fn();
    const copy = vi.fn();
    render(<MobileQuickActions bottom={80} onOpenNewAgent={create} onCopyAgentId={copy} />);
    const trigger = screen.getByTestId("mobile-chat-quick-actions");
    fireEvent.click(trigger);
    expect(screen.getByTestId("mobile-chat-quick-actions-menu")).toBeTruthy();
    fireEvent.click(trigger);
    expect(screen.queryByTestId("mobile-chat-quick-actions-menu")).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId("mobile-quick-action-left"));
    expect(dispatch).toHaveBeenCalledWith("paseo.chat.back");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId("mobile-quick-action-right"));
    expect(dispatch).toHaveBeenCalledWith("paseo.chat.forward");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId("mobile-quick-action-up"));
    expect(create).toHaveBeenCalledTimes(1);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId("mobile-quick-action-down"));
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it("dispatches only the direction and treats action-looking phrases as literal text", () => {
    useQuickBindings.setState(
      { ...defaults, "down-left": { phrase: "paseo/agent.interrupt" } },
      true,
    );
    try {
      const create = vi.fn();
      const copy = vi.fn();
      render(<MobileQuickActions bottom={80} onOpenNewAgent={create} onCopyAgentId={copy} />);
      fireEvent.click(screen.getByTestId("mobile-chat-quick-actions"));
      const option = screen.getByTestId("mobile-quick-action-down-left");
      expect(option.textContent).toContain("“paseo/agent.interrupt”");
      dispatch.mockClear();
      fireEvent.click(option);
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(insertPhraseAction, {
        index: directions.indexOf("down-left"),
      });
      expect(copy).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    } finally {
      useQuickBindings.setState(defaults, true);
    }
  });

  it("keeps quick navigation available in empty chats without an outline button", () => {
    platform.OS = "android";
    pane.mockReturnValueOnce({ host: "main", commands: { openNewAgent: vi.fn(), copyAgentId: vi.fn() } });
    render(
      <ChatOutlineRail
        activePrompt={createActivePromptPublisher()}
        prompts={[]}
        agentId="empty"
        onJumpToPrompt={vi.fn()}
        bottomOffset={80}
      />,
    );
    expect(screen.getByTestId("mobile-chat-quick-actions")).toBeTruthy();
    expect(screen.queryByTestId("mobile-chat-outline-scrub")).toBeNull();
  });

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

  it("shows nearby prompts before movement and ticks only when the selected prompt changes", () => {
    platform.OS = "android";
    selectionAsync.mockClear();
    const activePrompt = createActivePromptPublisher();
    activePrompt.publish(4);
    const entries = Array.from({ length: 7 }, (_, i) => ({
      ...prompts[0],
      seq: i + 1,
      preview: `Prompt ${i + 1}`,
    }));
    const jump = vi.fn();
    render(
      <ChatOutlineRail
        prompts={entries}
        activePrompt={activePrompt}
        onJumpToPrompt={jump}
        bottomOffset={80}
      />,
    );
    const current = () => within(screen.getByTestId("mobile-chat-outline-current"));
    expect(screen.queryByTestId("mobile-chat-outline-neighborhood")).toBeNull();
    act(() => gestures.begin());
    expect(screen.getByText("Prompt 2")).toBeTruthy();
    expect(current().getByText("Prompt 4")).toBeTruthy();
    expect(screen.getByText("Prompt 6")).toBeTruthy();
    expect(screen.queryByText("Prompt 7")).toBeNull();
    expect(screen.getByText("2026-12-05")).toBeTruthy();
    expect(current().getByText("12-05")).toBeTruthy();
    expect(current().getByText(/^\d{2}:\d{2}$/)).toBeTruthy();
    const row = screen.getByTestId("mobile-chat-outline-current");
    const neighbor = screen.getByTestId("mobile-chat-outline-neighbor-2");
    expect(row.style.height).toBe("42px");
    expect(neighbor.style.height).toBe(row.style.height);
    expect(selectionAsync).not.toHaveBeenCalled();

    act(() => {
      gestures.start({ translationY: -12 });
      gestures.update({ translationY: -35 });
    });
    expect(selectionAsync).not.toHaveBeenCalled();

    act(() => {
      gestures.update({ translationY: -36 });
      gestures.update({ translationY: -40 });
      gestures.update({ translationY: -71 });
    });
    expect(jump.mock.calls).toEqual([[3]]);
    expect(selectionAsync).toHaveBeenCalledTimes(1);
    expect(current().getByText("Prompt 3")).toBeTruthy();

    act(() => {
      gestures.update({ translationY: -108 });
      gestures.update({ translationY: -300 });
      gestures.finalize(null, true);
    });
    expect(jump.mock.calls).toEqual([[3], [1]]);
    expect(selectionAsync).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("mobile-chat-outline-neighborhood")).toBeNull();

    act(() => gestures.begin());
    expect(current().getByText("Prompt 1")).toBeTruthy();
    expect(screen.getByTestId("mobile-chat-outline-position").textContent).toBe("1 / 7");
    act(() => gestures.finalize(null, false));
    expect(screen.queryByTestId("mobile-chat-outline-neighborhood")).toBeNull();
    act(() => {
      activePrompt.publish(5);
      gestures.begin();
    });
    expect(current().getByText("Prompt 5")).toBeTruthy();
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
