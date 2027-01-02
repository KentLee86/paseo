// @vitest-environment jsdom
import type { PropsWithChildren } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RecentChats } from "./recent-chats";
const { callbacks, navigate, visits } = vi.hoisted(() => ({
  callbacks: {
    begin: () => {},
    move: (_event: { translationY: number }) => {},
    end: (_event: { translationY: number }, _ok: boolean) => {},
    tap: (_event: unknown, _ok: boolean) => {},
  },
  navigate: vi.fn(),
  visits: ["a", "b"].map((agentId) => ({
    agentId,
    serverId: "host",
    workspaceId: "workspace",
  })),
}));
vi.mock("react-native-gesture-handler", () => {
  const pan = {
    maxPointers: () => pan,
    activeOffsetY: () => pan,
    failOffsetX: () => pan,
    runOnJS: () => pan,
    onBegin: (fn: typeof callbacks.begin) => {
      callbacks.begin = fn;
      return pan;
    },
    onStart: () => pan,
    onUpdate: (fn: typeof callbacks.move) => {
      callbacks.move = fn;
      return pan;
    },
    onFinalize: (fn: typeof callbacks.end) => {
      callbacks.end = fn;
      return pan;
    },
  };
  const tap = {
    maxDuration: () => tap,
    maxDistance: () => tap,
    runOnJS: () => tap,
    onEnd: (fn: typeof callbacks.tap) => {
      callbacks.tap = fn;
      return tap;
    },
  };
  return {
    Gesture: { Pan: () => pan, Tap: () => tap, Exclusive: () => ({}) },
    GestureDetector: ({ children }: PropsWithChildren) => children,
  };
});
vi.mock("@/constants/touch-timing", () => ({ supportsTouchHaptics: false }));
vi.mock("expo-haptics", () => ({ selectionAsync: vi.fn() }));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: navigate }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/contexts/toast-context", () => ({ useOptionalToast: () => null }));
vi.mock("@/components/ui/centered-dialog", () => ({
  CenteredDialog: () => <div data-testid="opened" />,
}));
vi.mock("./recent-store", () => ({
  useVisits: () => visits,
  useSnippets: () => ({
    sent: { text: "message sample", time: 50 },
    reply: { text: "reply sample", time: 60 },
  }),
  agentFor: (_session: unknown, agentId: string) => ({
    // "b" finished its turn but left a background task running.
    status: agentId === "b" ? "running" : "idle",
    backgroundWork: agentId === "b" ? { count: 1 } : undefined,
    waitingOn: agentId === "b" ? 1 : 0,
    title: agentId,
    cwd: "/test",
    pendingPermissions: [],
    requiresAttention: agentId === "b",
  }),
  ensurePreview: () => {},
}));
vi.mock("@/stores/session-store", () => {
  const state = { sessions: { host: { workspaces: new Map() } } };
  return {
    selectAgentTurnPresentation: () => ({ isActive: false }),
    useSessionStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
      getState: () => state,
    }),
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  navigate.mockClear();
});
it("opens the list only on a short tap", () => {
  render(<RecentChats bottom={80} width={390} height={780} />);
  act(() => {
    callbacks.begin();
    callbacks.end({ translationY: 0 }, false);
    callbacks.tap({}, true);
  });
  expect(screen.getByTestId("opened")).toBeTruthy();
});
it.each([
  [0, 0, false, false],
  [-52, 0, true, false],
  [-52, -52, false, false],
  [-52, -52, true, true],
] as const)(
  "releases without opening a dialog after a hold or drag (%i to %i, success %s)",
  (move, end, success, go) => {
    vi.useFakeTimers();
    render(<RecentChats bottom={80} width={390} height={780} />);
    act(() => {
      callbacks.begin();
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByTestId("recent-preview")).toBeTruthy();
    act(() => {
      callbacks.move({ translationY: move });
      callbacks.end({ translationY: end }, success);
      callbacks.tap({}, false);
    });
    expect(screen.queryByTestId("recent-preview")).toBeNull();
    expect(screen.queryByTestId("opened")).toBeNull();
    expect(navigate).toHaveBeenCalledTimes(go ? 1 : 0);
    if (go) expect(navigate).toHaveBeenCalledWith({ ...visits[1], asTab: true });
  },
);

it("makes done and awaiting review distinct even in the drag preview", () => {
  vi.useFakeTimers();
  render(<RecentChats bottom={80} width={390} height={780} />);
  act(() => {
    callbacks.begin();
    vi.advanceTimersByTime(500);
  });
  const preview = screen.getByTestId("recent-preview");
  expect(preview.textContent).toContain("message sample");
  expect(preview.textContent).toContain("reply sample");
  expect(preview.textContent?.indexOf("message sample")).toBeLessThan(
    preview.textContent?.indexOf("reply sample") ?? 0,
  );
  const done = screen.getByTestId("recent-status-done");
  const review = screen.getByTestId("recent-status-attention");
  expect(done.textContent).toContain("sidebar.statusBucket.done");
  expect(review.textContent).toContain("sidebar.statusBucket.readyToReview");
  const colors = [done, review].map((item) => getComputedStyle(item).backgroundColor);
  expect(colors[0]).not.toEqual(colors[1]);
  expect(colors).not.toContain("rgba(0, 0, 0, 0)");
});
