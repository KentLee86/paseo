import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { createStore, useStore } from "zustand";
import { RetainedPanelActivity, useRetainedPanelActive } from "@/components/retained-panel";
import { useLeadingRegionLayout } from "@/shell-layout/provider";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import { usePanelStore } from "@/stores/panel-store";
import type { OverlayMobilePanelView } from "./model";

/** Published from the UI thread's own position, so it clears as soon as the panel moves. */
export function createPanelAtRestStore() {
  return createStore<{ panel: OverlayMobilePanelView | null }>(() => ({ panel: null }));
}

export const PanelAtRestContext = createContext(createPanelAtRestStore());

/** The side panel the caller is in, if any. A panel does not cover what it holds. */
export const SidePanelContext = createContext<OverlayMobilePanelView | null>(null);

// Opening a panel and going straight back is common. Resting right away would trade a second of
// drawing for two passes over the transcript.
export const PANEL_COVER_REST_DELAY_MS = 1000;

/**
 * Whether an open side panel hides everything under it. The right panel spans the window whenever it
 * slides over it. The list may leave part of a workspace in view, as on an unfolded phone, and then
 * covers nothing.
 */
export function useIsCoveredByPanel(): boolean {
  const panel = useStore(useContext(PanelAtRestContext), (state) => state.panel);
  const ownPanel = useContext(SidePanelContext);
  // The command to close arrives here before the UI thread starts the slide.
  const isRequested = usePanelStore((state) => state.mobilePanel.target === panel);
  const { width: listWidth } = useLeadingRegionLayout();
  const { width: windowWidth } = useViewportSnapshot();
  if (panel === null || panel === ownPanel || !isRequested) return false;
  return panel === "file-explorer" || listWidth >= windowWidth;
}

/**
 * Whether the content `contentKey` names may stop following its data because a panel covers it.
 * It has to be `ready` first, so a panel that is open at launch still lets the conversation under it
 * fill in and be there when the panel closes.
 */
export function useRestsUnderPanel({
  contentKey,
  ready,
}: {
  contentKey: string | null;
  ready: boolean;
}): boolean {
  const covered = useIsCoveredByPanel();
  const panelActive = useRetainedPanelActive();
  const [restingKey, setRestingKey] = useState<string | null>(null);
  const mayRest = covered && panelActive && ready && contentKey !== null;

  useEffect(() => {
    if (!mayRest) {
      setRestingKey(null);
      return;
    }
    const timer = setTimeout(() => setRestingKey(contentKey), PANEL_COVER_REST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [contentKey, mayRest]);

  return mayRest && restingKey === contentKey;
}

/**
 * Holds `children` at what they last showed while a side panel covers them, the way a retained panel
 * holds a workspace that is not in front. They read the current data when the panel starts to leave.
 */
export function RestUnderPanel({
  contentKey,
  ready,
  children,
}: {
  contentKey: string | null;
  ready: boolean;
  children: ReactNode;
}) {
  const resting = useRestsUnderPanel({ contentKey, ready });
  return <RetainedPanelActivity active={!resting}>{children}</RetainedPanelActivity>;
}
