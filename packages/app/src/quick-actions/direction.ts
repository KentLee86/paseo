const directions = [
  "right",
  "down-right",
  "down",
  "down-left",
  "left",
  "up-left",
  "up",
  "up-right",
] as const;
export type QuickDirection = (typeof directions)[number];

export function resolveQuickDirection(
  x: number,
  y: number
): QuickDirection | null {
  if (Math.hypot(x, y) < 32) return null;
  const wedge = Math.round(Math.atan2(y, x) / (Math.PI / 4));
  return directions[(wedge + directions.length) % directions.length];
}
