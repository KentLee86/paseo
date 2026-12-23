import { useSyncExternalStore } from "react";

/**
 * Why every indicator in the app moves at the calm pace. `setting` is the user's switch in
 * Appearance; `powerSave` is the phone's power saving mode.
 */
export type CalmReason = "setting" | "powerSave";

export interface IndicatorPace {
  set(reason: CalmReason, on: boolean): void;
  has(reason: CalmReason): boolean;
  /** True while at least one reason holds. */
  calm(): boolean;
  subscribe(listener: () => void): () => void;
}

/**
 * How often an indicator moves at the calm pace. An indicator that never moves reads as an app that
 * hangs, and one that turns thirty times a second keeps the screen awake to say one bit. Two moves a
 * second still say "running".
 */
export const CALM_TICK_MS = 500;

export function createIndicatorPace(): IndicatorPace {
  const reasons = new Set<CalmReason>();
  const listeners = new Set<() => void>();
  return {
    set(reason, on) {
      if (reasons.has(reason) === on) return;
      if (on) reasons.add(reason);
      else reasons.delete(reason);
      for (const listener of listeners) listener();
    },
    has: (reason) => reasons.has(reason),
    calm: () => reasons.size > 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The app's one instance. */
export const indicatorPace = createIndicatorPace();

export function useIndicatorsCalm(): boolean {
  return useSyncExternalStore(indicatorPace.subscribe, indicatorPace.calm, indicatorPace.calm);
}
