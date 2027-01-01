import React, { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, type ActivityIndicatorProps, StyleSheet, View } from "react-native";
import { useIndicatorsCalm } from "@/components/indicator-motion/pace";
import { RingTurner } from "@/components/status-ring/turner";

interface LoadingSpinnerProps {
  color: string;
  size?: ActivityIndicatorProps["size"];
  style?: ActivityIndicatorProps["style"];
  /** What is loading. Screen readers announce "Loading" when this is absent. */
  accessibilityLabel?: string;
}

// The boxes ActivityIndicator takes for its named sizes, so nothing around a spinner moves with the pace.
const NAMED_SIZES = { small: 20, large: 36 } as const;

export function LoadingSpinner({
  color,
  size = "small",
  style,
  accessibilityLabel,
}: LoadingSpinnerProps) {
  const { t } = useTranslation();
  const calm = useIndicatorsCalm();
  const label = accessibilityLabel ?? t("common.loading");
  if (calm) {
    return (
      <View
        style={[styles.box, style]}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={label}
      >
        <CalmRing color={color} size={typeof size === "string" ? NAMED_SIZES[size] : size} />
      </View>
    );
  }
  return (
    <ActivityIndicator
      size={size}
      color={color}
      style={style}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
    />
  );
}

/**
 * The spinner of the calm pace: a faint ring with one quarter drawn solid, turned by the clock the
 * status rings are on. The platform's own spinner turns at the display's rate, and Android hides it
 * when it is told not to animate.
 */
function CalmRing({ color, size }: { color: string; size: number }) {
  const { box, place, track, quarter } = useMemo(() => {
    // The platform spinner leaves a margin inside its box; an eighth of it matches by eye.
    const diameter = Math.round(size * 0.75);
    const spot = { position: "absolute", width: diameter, height: diameter } as const;
    const circle = {
      ...spot,
      borderRadius: diameter / 2,
      borderWidth: Math.max(1.5, size / 12),
    } as const;
    return {
      box: { width: size, height: size, alignItems: "center", justifyContent: "center" } as const,
      place: spot,
      track: { ...circle, borderColor: color, opacity: 0.3 },
      quarter: { ...circle, borderColor: "transparent", borderTopColor: color },
    };
  }, [color, size]);
  return (
    <View style={box} testID="calm-spinner">
      <View style={track} />
      <RingTurner place={place} style={quarter} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center" },
});
