import { memo } from "react";
import { View } from "react-native";
import {
  StatusRingFrame,
  type StatusRingProps,
  rotatorStyles,
  styles,
} from "@/components/status-ring/frame";
import { RingTurner } from "@/components/status-ring/turner";

/** The running indicator. */
export const StatusRing = memo(function StatusRing({ backdrop }: StatusRingProps) {
  return (
    <StatusRingFrame backdrop={backdrop}>
      <RingTurner place={rotatorStyles.rotator}>
        <View style={styles.arc} />
      </RingTurner>
    </StatusRingFrame>
  );
});
