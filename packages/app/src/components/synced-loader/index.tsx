import { useEffect } from "react";
import { Animated, View } from "react-native";
import { DrawBounds } from "@/components/draw-bounds";
import { useIndicatorMotion } from "@/components/indicator-motion";
import {
  CALM_ADVANCE_MS,
  sharedIndicatorClock,
  useRunningClock,
} from "@/components/indicator-motion/clock";
import { useIndicatorsCalm } from "@/components/indicator-motion/pace";
import { type SyncedLoaderProps, useSyncedLoaderLayout } from "./layout";
import {
  SYNCED_LOADER_DOT_COUNT,
  SYNCED_LOADER_RESTING_STEP,
  getSyncedLoaderDotOpacity,
} from "./state";
import { createSyncedLoaderStepTicker } from "./step-ticker";

const DOTS = Array.from({ length: SYNCED_LOADER_DOT_COUNT }, (_, dot) => dot);
const STEPS = DOTS;

// The step every loader in the app is on. It lives in the native animation driver: setting it
// updates the dots on the UI thread without a React render or a shadow tree commit.
const step = new Animated.Value(SYNCED_LOADER_RESTING_STEP, { useNativeDriver: true });
const ticker = createSyncedLoaderStepTicker((nextStep) => step.setValue(nextStep));

const blinking = DOTS.map((dot) => ({
  opacity: step.interpolate({
    inputRange: STEPS,
    outputRange: STEPS.map((atStep) => getSyncedLoaderDotOpacity(atStep, dot)),
  }),
}));

// At the calm pace the dots take one step a tick of the clock the rings are on, so both draw once.
const calmPosition = sharedIndicatorClock.cycle(SYNCED_LOADER_DOT_COUNT * CALM_ADVANCE_MS, {
  steps: SYNCED_LOADER_DOT_COUNT,
});
const calmBlinking = DOTS.map((dot) => ({
  opacity: calmPosition.interpolate({
    inputRange: STEPS.map((atStep) => atStep * CALM_ADVANCE_MS),
    outputRange: STEPS.map((atStep) => getSyncedLoaderDotOpacity(atStep, dot)),
  }),
}));

const resting = DOTS.map((dot) => ({
  opacity: getSyncedLoaderDotOpacity(SYNCED_LOADER_RESTING_STEP, dot),
}));

/**
 * Native loader. The step changes six times a cycle, so a timer wakes the JS thread six times a
 * cycle and hands the step to the native animation driver. No frame callback runs between steps.
 */
export function SyncedLoader(props: SyncedLoaderProps) {
  const layout = useSyncedLoaderLayout(props);
  const motion = useIndicatorMotion();
  const calm = useIndicatorsCalm();
  const steps = calm ? calmBlinking : blinking;
  const dots = motion === "resting" ? resting : steps;
  const moving = motion === "moving";

  useRunningClock(sharedIndicatorClock, moving && calm);
  useEffect(() => {
    if (!moving || calm) return;
    return ticker.run();
  }, [calm, moving]);

  return (
    <View style={layout.container} testID="synced-loader">
      <DrawBounds style={layout.grid}>
        <View style={layout.grid} collapsable={false}>
          {DOTS.map((dot) => (
            <Animated.View
              key={dot}
              style={[layout.dots[dot], dots[dot]]}
              testID="synced-loader-dot"
            />
          ))}
        </View>
      </DrawBounds>
    </View>
  );
}
