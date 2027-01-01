import { View } from "react-native";
import { useIndicatorMotion } from "@/components/indicator-motion";
import {
  calmDurationMs,
  type IndicatorLoop,
  useIndicatorLoop,
} from "@/components/indicator-motion/loop.web";
import { useIndicatorsCalm } from "@/components/indicator-motion/pace";
import { STATUS_RING_PERIOD_MS, STATUS_RING_STEPS } from "@/components/status-ring/geometry";
import type { RingTurnerProps } from "./turner";

// A sidebar full of agents can hold dozens of rings at once; the shared phase keeps them turning as
// one, and a row that appears mid-flight lands in step with the rings already turning.
const TURNING: IndicatorLoop = {
  keyframes: [
    { transform: "rotate(0deg)", easing: `steps(${STATUS_RING_STEPS})` },
    { transform: "rotate(360deg)" },
  ],
  durationMs: STATUS_RING_PERIOD_MS,
  phase: "shared",
};

// Nine positions a turn, as on the phone's calm clock.
const CALM_STEPS = 9;
const TURNING_CALMLY: IndicatorLoop = {
  keyframes: [
    { transform: "rotate(0deg)", easing: `steps(${CALM_STEPS})` },
    { transform: "rotate(360deg)" },
  ],
  durationMs: calmDurationMs(CALM_STEPS),
  phase: "shared",
};

/** Turns part of a ring. The browser's compositor does the turning; see `loop.web.ts`. */
export function RingTurner({ style, place, children }: RingTurnerProps) {
  const moving = useIndicatorMotion() === "moving";
  const loop = useIndicatorsCalm() ? TURNING_CALMLY : TURNING;
  const ref = useIndicatorLoop(moving ? loop : null);

  return (
    <View ref={ref} style={[place, style]}>
      {children}
    </View>
  );
}
