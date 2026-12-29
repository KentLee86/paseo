/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { usePanelStore } from "@/stores/panel-store";
import type { OverlayMobilePanelView } from "./model";
import {
  createPanelAtRestStore,
  PANEL_COVER_REST_DELAY_MS,
  PanelAtRestContext,
  SidePanelContext,
  useRestsUnderPanel,
} from "./panel-cover";

const layout = vi.hoisted(() => ({ list: 400, window: 400 }));

vi.mock("@/shell-layout/provider", () => ({
  useLeadingRegionLayout: () => ({ width: layout.list }),
}));
vi.mock("@/shell-layout/viewport-context", () => ({
  useViewportSnapshot: () => ({ width: layout.window }),
}));

const initialPanelState = usePanelStore.getState();

function requestPanel(target: "agent" | OverlayMobilePanelView) {
  usePanelStore.setState((state) => ({
    mobilePanel: { target, revision: state.mobilePanel.revision + 1 },
  }));
}

function renderRest(
  initialProps: { contentKey: string | null; ready: boolean },
  ownPanel: OverlayMobilePanelView | null = null,
) {
  const store = createPanelAtRestStore();
  let setPanelActive: (active: boolean) => void = () => {};
  function Wrapper({ children }: { children: ReactNode }) {
    const [active, setActive] = useState(true);
    setPanelActive = setActive;
    return (
      <PanelAtRestContext.Provider value={store}>
        <SidePanelContext.Provider value={ownPanel}>
          <RetainedPanelActivity active={active}>{children}</RetainedPanelActivity>
        </SidePanelContext.Provider>
      </PanelAtRestContext.Provider>
    );
  }
  const view = renderHook(useRestsUnderPanel, { initialProps, wrapper: Wrapper });
  return {
    rests: () => view.result.current,
    rerender: view.rerender,
    list: (atRest: boolean) => act(() => store.setState({ panel: atRest ? "agent-list" : null })),
    explorer: () => act(() => store.setState({ panel: "file-explorer" })),
    request: (target: "agent" | OverlayMobilePanelView) => act(() => requestPanel(target)),
    panelActive: (active: boolean) => act(() => setPanelActive(active)),
    wait: (ms: number) => act(() => vi.advanceTimersByTime(ms)),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  layout.list = 400;
  layout.window = 400;
  requestPanel("agent-list");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  usePanelStore.setState(initialPanelState, true);
});

describe("useRestsUnderPanel", () => {
  const chat = { contentKey: "chat-a", ready: true };

  it("rests once the open list has stood still for the delay", () => {
    const view = renderRest(chat);
    view.wait(PANEL_COVER_REST_DELAY_MS * 2);
    expect(view.rests()).toBe(false);

    view.list(true);
    view.wait(PANEL_COVER_REST_DELAY_MS - 1);
    expect(view.rests()).toBe(false);
    view.wait(1);
    expect(view.rests()).toBe(true);
  });

  it("follows its data again as soon as the list moves or is told to close", () => {
    const view = renderRest(chat);
    view.list(true);
    view.wait(PANEL_COVER_REST_DELAY_MS);
    expect(view.rests()).toBe(true);
    view.list(false);
    expect(view.rests()).toBe(false);

    view.list(true);
    expect(view.rests()).toBe(false);
    view.wait(PANEL_COVER_REST_DELAY_MS);
    expect(view.rests()).toBe(true);
    view.request("agent");
    expect(view.rests()).toBe(false);
  });

  it("never rests beside a list that leaves the workspace in view", () => {
    layout.window = 900;
    const view = renderRest(chat);
    view.list(true);
    view.wait(PANEL_COVER_REST_DELAY_MS * 2);
    expect(view.rests()).toBe(false);
  });

  it("waits for the conversation to be ready, and starts over for another one", () => {
    const view = renderRest({ ...chat, ready: false });
    view.list(true);
    view.wait(PANEL_COVER_REST_DELAY_MS * 2);
    expect(view.rests()).toBe(false);

    view.rerender(chat);
    view.wait(PANEL_COVER_REST_DELAY_MS);
    expect(view.rests()).toBe(true);

    view.rerender({ ...chat, contentKey: "chat-b" });
    expect(view.rests()).toBe(false);
    view.wait(PANEL_COVER_REST_DELAY_MS);
    expect(view.rests()).toBe(true);

    view.rerender({ ...chat, contentKey: null });
    expect(view.rests()).toBe(false);
  });

  it("shows a workspace's current data when it comes to the front under the list", () => {
    const view = renderRest(chat);
    view.list(true);
    view.panelActive(false);
    view.wait(PANEL_COVER_REST_DELAY_MS * 2);
    view.panelActive(true);
    expect(view.rests()).toBe(false);
    view.wait(PANEL_COVER_REST_DELAY_MS);
    expect(view.rests()).toBe(true);
  });

  it("rests under the right panel too, whatever width the list has", () => {
    layout.list = 200;
    const view = renderRest(chat);
    view.request("file-explorer");
    view.explorer();
    view.wait(PANEL_COVER_REST_DELAY_MS);
    expect(view.rests()).toBe(true);
    view.request("agent");
    expect(view.rests()).toBe(false);
  });

  it("keeps a conversation inside the open panel alive", () => {
    const view = renderRest(chat, "file-explorer");
    view.request("file-explorer");
    view.explorer();
    view.wait(PANEL_COVER_REST_DELAY_MS * 2);
    expect(view.rests()).toBe(false);
  });
});
