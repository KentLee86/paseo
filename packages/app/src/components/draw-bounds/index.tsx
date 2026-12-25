import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";

export interface DrawBoundsProps {
  /** Where the bounding view goes in its parent; only Android has one. */
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}

/**
 * Keeps a change inside `children` from redrawing the rest of the window. Give it one child that
 * draws nothing outside its own box: a spinning indicator, or a scrolling viewport.
 *
 * Only Android needs telling; see `modules/paseo-draw-bounds`. Browsers and iOS work it out.
 */
export function DrawBounds({ children }: DrawBoundsProps): ReactNode {
  return children;
}
