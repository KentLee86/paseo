import { describe, expect, it } from "vitest";
import {
  FIT_SCALE_EPSILON,
  FIT_TRANSFORM,
  canPanContent,
  clampTransform,
  fitContentSize,
  isActivePinchUpdate,
  isAtFitScale,
  isPointInsideTransformedContent,
  panContent,
  resolveFitSwipeStep,
  zoomContentAtPoint,
} from "./geometry";

const viewport = { width: 800, height: 600 };
const fittedContent = { width: 800, height: 400 };

describe("zoomable viewport geometry", () => {
  it("rejects Android's terminal pinch update after a touch has lifted", () => {
    expect(isActivePinchUpdate(1, 2)).toBe(false);
    expect(isActivePinchUpdate(2, 2)).toBe(true);
  });

  it("fits content inside the viewport without changing its aspect ratio", () => {
    expect(fitContentSize({ width: 1600, height: 800 }, viewport)).toEqual(fittedContent);
    expect(fitContentSize({ width: 400, height: 800 }, viewport)).toEqual({
      width: 300,
      height: 600,
    });
  });

  it("fits within presentation padding and caps without shrinking the zoom viewport", () => {
    expect(
      fitContentSize({ width: 1600, height: 800 }, viewport, {
        padding: 20,
        maxWidth: 600,
        maxHeight: 500,
      }),
    ).toEqual({ width: 600, height: 300 });
  });

  it("distinguishes backdrop taps from taps on transformed content", () => {
    expect(
      isPointInsideTransformedContent({
        point: { x: 400, y: 300 },
        transform: FIT_TRANSFORM,
        fittedContent,
        viewport,
      }),
    ).toBe(true);
    expect(
      isPointInsideTransformedContent({
        point: { x: 400, y: 50 },
        transform: FIT_TRANSFORM,
        fittedContent,
        viewport,
      }),
    ).toBe(false);
    expect(
      isPointInsideTransformedContent({
        point: { x: 10, y: 10 },
        transform: { scale: 2, x: 0, y: 0 },
        fittedContent,
        viewport,
      }),
    ).toBe(true);
  });

  it("returns to the centered fit transform at the minimum scale", () => {
    expect(
      clampTransform({ scale: 0.5, x: 200, y: -200 }, fittedContent, viewport, {
        minScale: 1,
        maxScale: 8,
      }),
    ).toEqual(FIT_TRANSFORM);
  });

  it("keeps the focal content point under the cursor while zooming", () => {
    expect(
      zoomContentAtPoint({
        transform: FIT_TRANSFORM,
        scale: 2,
        focalPoint: { x: 600, y: 300 },
        fittedContent,
        viewport,
        limits: { minScale: 1, maxScale: 8 },
      }),
    ).toEqual({ scale: 2, x: -200, y: 0 });
  });

  it("clamps panning to the scaled content edges", () => {
    expect(
      panContent({
        transform: { scale: 2, x: 0, y: 0 },
        delta: { x: 900, y: -900 },
        fittedContent,
        viewport,
        limits: { minScale: 1, maxScale: 8 },
      }),
    ).toEqual({ scale: 2, x: 400, y: -100 });
  });

  it("allows Mermaid consumers to zoom below fit without inventing translation", () => {
    expect(
      clampTransform({ scale: 0.25, x: 100, y: 100 }, fittedContent, viewport, {
        minScale: 0.25,
        maxScale: 8,
      }),
    ).toEqual({ scale: 0.25, x: 0, y: 0 });
  });

  it.each([0.25, 1.25, 8])("keeps free panning unbounded at non-fit scale %s", (scale) => {
    expect(
      panContent({
        transform: { scale, x: 100_000, y: -100_000 },
        delta: { x: 5000, y: -7000 },
        fittedContent,
        viewport,
        limits: { minScale: 0.25, maxScale: 8, panMode: "free" },
      }),
    ).toEqual({ scale, x: 105_000, y: -107_000 });
  });

  it.each([1, 1 + FIT_SCALE_EPSILON / 2, 1 - FIT_SCALE_EPSILON / 2])(
    "locks free panning to the centered fit transform at scale %s",
    (scale) => {
      expect(
        clampTransform({ scale, x: 240, y: -180 }, fittedContent, viewport, {
          minScale: 0.25,
          maxScale: 8,
          panMode: "free",
        }),
      ).toEqual(FIT_TRANSFORM);
      expect(
        panContent({
          transform: { scale, x: 0, y: 0 },
          delta: { x: 120, y: -80 },
          fittedContent,
          viewport,
          limits: { minScale: 0.25, maxScale: 8, panMode: "free" },
        }),
      ).toEqual(FIT_TRANSFORM);
    },
  );

  it("keeps the focal point of an offscreen image when zooming to a non-fit scale in free mode", () => {
    expect(
      zoomContentAtPoint({
        transform: { scale: 2, x: 2000, y: -3000 },
        scale: 0.5,
        focalPoint: { x: 400, y: 300 },
        fittedContent,
        viewport,
        limits: { minScale: 0.25, maxScale: 8, panMode: "free" },
      }),
    ).toEqual({ scale: 0.5, x: 500, y: -750 });
  });

  it("returns an offscreen image to the centered fit transform when zooming back to fit in free mode", () => {
    expect(
      zoomContentAtPoint({
        transform: { scale: 2, x: 2000, y: -3000 },
        scale: 1,
        focalPoint: { x: 400, y: 300 },
        fittedContent,
        viewport,
        limits: { minScale: 0.25, maxScale: 8, panMode: "free" },
      }),
    ).toEqual(FIT_TRANSFORM);
  });

  it("can pan only when the scaled content overflows the viewport on some axis", () => {
    expect(canPanContent(1, fittedContent, viewport)).toBe(false);
    // Zoomed above 100% but still fits on both axes.
    expect(canPanContent(1, { width: 400, height: 300 }, viewport)).toBe(false);
    expect(canPanContent(1.25, { width: 600, height: 400 }, viewport)).toBe(false);
    // Overflows width only.
    expect(canPanContent(1.25, fittedContent, viewport)).toBe(true);
    // Overflows height only.
    expect(canPanContent(1.25, { width: 400, height: 500 }, viewport)).toBe(true);
    expect(canPanContent(0.5, fittedContent, viewport)).toBe(false);
  });

  it("allows free panning at any scale other than fit", () => {
    expect(canPanContent(1, fittedContent, viewport, "free")).toBe(false);
    expect(canPanContent(0.25, fittedContent, viewport, "free")).toBe(true);
    expect(canPanContent(0.8, fittedContent, viewport, "free")).toBe(true);
    expect(canPanContent(1.25, fittedContent, viewport, "free")).toBe(true);
    expect(canPanContent(8, fittedContent, viewport, "free")).toBe(true);
  });

  it("detects fit scale within FIT_SCALE_EPSILON", () => {
    expect(isAtFitScale(1)).toBe(true);
    expect(isAtFitScale(1.0005)).toBe(true);
    // In IEEE 754, 1.001 - 1 is 0.0009999999999998899 (< 0.001), so use 1.0011 above the upper edge.
    expect(isAtFitScale(1.0011)).toBe(false);
    expect(isAtFitScale(0.999)).toBe(false);
  });

  it("resolves horizontal fit swipes and ignores short or vertical drags", () => {
    expect(resolveFitSwipeStep({ x: -56, y: 0 })).toBe(1);
    expect(resolveFitSwipeStep({ x: 56, y: 0 })).toBe(-1);
    expect(resolveFitSwipeStep({ x: -55, y: 0 })).toBeNull();
    expect(resolveFitSwipeStep({ x: -60, y: 40 })).toBeNull();
    expect(resolveFitSwipeStep({ x: 0, y: 120 })).toBeNull();
  });
});
