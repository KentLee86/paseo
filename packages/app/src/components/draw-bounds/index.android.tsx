import { requireNativeView } from "expo";
import type { ReactNode } from "react";
import type { ViewProps } from "react-native";
import type { DrawBoundsProps } from "./index";

const NativeDrawBounds = requireNativeView<ViewProps>("PaseoDrawBounds");

export function DrawBounds({ style, children }: DrawBoundsProps): ReactNode {
  return (
    <NativeDrawBounds style={style} pointerEvents="box-none">
      {children}
    </NativeDrawBounds>
  );
}
