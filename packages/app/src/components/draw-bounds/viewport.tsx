import type { ReactNode, Ref } from "react";
import { View } from "react-native";
import { DrawBounds } from "@/components/draw-bounds";

const FILL = { flex: 1 } as const;

/**
 * The box of a scrolling list that fills its parent. What changes in the list redraws this box at
 * most, and what changes beyond its edge redraws nothing.
 */
export function ViewportBounds({ ref, children }: { ref?: Ref<View>; children: ReactNode }) {
  return (
    <DrawBounds style={FILL}>
      <View ref={ref} style={FILL} collapsable={false}>
        {children}
      </View>
    </DrawBounds>
  );
}
