import { View, type ViewStyle } from "react-native";
import { useIndicatorMotion } from "@/components/indicator-motion";
import {
  calmDurationMs,
  type IndicatorLoop,
  useIndicatorLoop,
} from "@/components/indicator-motion/loop.web";
import { useIndicatorsCalm } from "@/components/indicator-motion/pace";
import { type SyncedLoaderProps, useSyncedLoaderLayout } from "./layout";
import {
  SYNCED_LOADER_DOT_COUNT,
  SYNCED_LOADER_DURATION_MS,
  SYNCED_LOADER_RESTING_STEP,
  getSyncedLoaderDotOpacity,
} from "./state";

const DOTS = Array.from({ length: SYNCED_LOADER_DOT_COUNT }, (_, dot) => dot);

// One keyframe per step, held until the next: `step-end` makes the opacity jump instead of fade.
// The shared phase keeps every loader in the app on the same step.
const BLINKING: IndicatorLoop[] = DOTS.map((dot) => ({
  keyframes: [
    ...DOTS.map((step) => ({
      offset: step / SYNCED_LOADER_DOT_COUNT,
      opacity: getSyncedLoaderDotOpacity(step, dot),
      easing: "step-end",
    })),
    { offset: 1, opacity: getSyncedLoaderDotOpacity(0, dot) },
  ],
  durationMs: SYNCED_LOADER_DURATION_MS,
  phase: "shared",
}));

const BLINKING_CALMLY = BLINKING.map(
  (loop): IndicatorLoop => ({ ...loop, durationMs: calmDurationMs(SYNCED_LOADER_DOT_COUNT) }),
);

const RESTING = DOTS.map(
  (dot): ViewStyle => ({ opacity: getSyncedLoaderDotOpacity(SYNCED_LOADER_RESTING_STEP, dot) }),
);

/**
 * Web loader. Each dot steps through its six opacities on the browser's compositor, which draws a
 * frame when a step changes and nothing in between; see `loop.web.ts`.
 */
export function SyncedLoader(props: SyncedLoaderProps) {
  const layout = useSyncedLoaderLayout(props);
  const moving = useIndicatorMotion() === "moving";
  const loops = useIndicatorsCalm() ? BLINKING_CALMLY : BLINKING;

  return (
    <View style={layout.container} testID="synced-loader">
      <View style={layout.grid}>
        {DOTS.map((dot) => (
          <Dot key={dot} dot={dot} style={layout.dots[dot]} loop={moving ? loops[dot] : null} />
        ))}
      </View>
    </View>
  );
}

function Dot({ dot, style, loop }: { dot: number; style: ViewStyle; loop: IndicatorLoop | null }) {
  const dotRef = useIndicatorLoop(loop);
  return <View ref={dotRef} style={[style, RESTING[dot]]} testID="synced-loader-dot" />;
}
