import { useMemo } from "react";
import { Animated, type StyleProp, type ViewStyle } from "react-native";
import { type IndicatorMotion, useIndicatorMotion } from "@/components/indicator-motion";
import { sharedIndicatorClock, useRunningClock } from "@/components/indicator-motion/clock";
import { getIndicatorSteps } from "@/components/indicator-motion/steps";

const PULSE_MS = 2000;

// Same 0.4 <-> 0.8 pulse as `skeleton.web.tsx`. It rides the indicators' shared clock and step grid,
// so a placeholder and a ring on screen together cost the frames of one of them.
const pulsing = {
  opacity: sharedIndicatorClock
    .cycle(PULSE_MS, { steps: getIndicatorSteps(PULSE_MS) })
    .interpolate({ inputRange: [0, PULSE_MS / 2, PULSE_MS], outputRange: [0.4, 0.8, 0.4] }),
};
const resting = { opacity: 0.4 };

/** Opaque handle shared by a skeleton's shapes so they animate in lockstep. */
class SkeletonPulseHandle {
  readonly #motion: IndicatorMotion;

  constructor(motion: IndicatorMotion) {
    this.#motion = motion;
  }

  static styleOf(handle: SkeletonPulseHandle): typeof pulsing | typeof resting {
    return handle.#motion === "resting" ? resting : pulsing;
  }
}

export type { SkeletonPulseHandle };

const HANDLES: Record<IndicatorMotion, SkeletonPulseHandle> = {
  moving: new SkeletonPulseHandle("moving"),
  held: new SkeletonPulseHandle("held"),
  resting: new SkeletonPulseHandle("resting"),
};

/** The skeleton's motion, shared by its shapes. It runs only while the skeleton can be seen. */
export function useSkeletonPulse(): SkeletonPulseHandle {
  const motion = useIndicatorMotion();
  useRunningClock(sharedIndicatorClock, motion === "moving");
  return HANDLES[motion];
}

/** A placeholder shape; `style` sets its size, radius and color. */
export function SkeletonPulse({
  pulse,
  style,
  testID = "skeleton-pulse",
}: {
  pulse: SkeletonPulseHandle;
  style: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const pulseStyle = useMemo(() => [style, SkeletonPulseHandle.styleOf(pulse)], [pulse, style]);
  return <Animated.View style={pulseStyle} testID={testID} />;
}
