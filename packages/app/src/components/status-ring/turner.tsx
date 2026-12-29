import type { ReactNode } from "react";
import { Animated, type ViewStyle } from "react-native";
import { DrawBounds } from "@/components/draw-bounds";
import { useIndicatorMotion } from "@/components/indicator-motion";
import { sharedIndicatorClock, useRunningClock } from "@/components/indicator-motion/clock";
import { STATUS_RING_PERIOD_MS, STATUS_RING_STEPS } from "@/components/status-ring/geometry";

// One rotation for every ring in the app, so a row that appears mid-flight lands in step with the
// rings already turning.
const rotation = sharedIndicatorClock
  .cycle(STATUS_RING_PERIOD_MS, { steps: STATUS_RING_STEPS })
  .interpolate({
    inputRange: [0, STATUS_RING_PERIOD_MS],
    outputRange: ["0deg", "360deg"],
  });
const turning = { transform: [{ rotate: rotation }] };

export interface RingTurnerProps {
  /** Where the turning part goes in the ring, and its size. */
  place: ViewStyle;
  /** How it looks. Not a Unistyles style: the native animation driver writes to the same node. */
  style?: ViewStyle;
  children?: ReactNode;
}

/** Turns part of a ring. The native animation driver does the turning; see `clock.ts`. */
export function RingTurner({ style, place, children }: RingTurnerProps) {
  const motion = useIndicatorMotion();
  useRunningClock(sharedIndicatorClock, motion === "moving");

  return (
    <DrawBounds style={place}>
      <Animated.View style={[place, style, motion !== "resting" && turning]}>
        {children}
      </Animated.View>
    </DrawBounds>
  );
}
