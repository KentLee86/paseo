/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { indicatorPace } from "@/components/indicator-motion/pace";
import { LoadingSpinner } from "./loading-spinner";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let root: Root;
let host: HTMLDivElement;
// jsdom has no Web Animations API, which is what turns the ring in a browser.
const animate = vi.fn((_keyframes: Keyframe[], _timing: { duration: number }) => ({
  cancel: vi.fn(),
}));

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  animate.mockClear();
  Object.assign(HTMLElement.prototype, { animate });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  indicatorPace.set("setting", false);
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  host.remove();
  vi.unstubAllGlobals();
});

function calmRing() {
  return host.querySelector('[data-testid="calm-spinner"]');
}

it("swaps the platform spinner for the calm ring at the calm pace, and back", () => {
  act(() => root.render(<LoadingSpinner color="#888888" />));
  expect(host.querySelector("svg")).not.toBeNull();
  expect(calmRing()).toBeNull();

  act(() => indicatorPace.set("setting", true));
  expect(host.querySelector("svg")).toBeNull();
  expect(calmRing()).not.toBeNull();

  act(() => indicatorPace.set("setting", false));
  expect(host.querySelector("svg")).not.toBeNull();
  expect(calmRing()).toBeNull();
});

it("turns the calm ring twice a second", () => {
  indicatorPace.set("setting", true);
  act(() => root.render(<LoadingSpinner color="#888888" />));
  expect(animate).toHaveBeenCalledTimes(1);
  const [keyframes, timing] = animate.mock.calls[0]!;
  const steps = Number(/steps\((\d+)\)/.exec(String(keyframes[0]!.easing))![1]);
  expect(timing.duration / steps).toBe(500);
});

it("keeps announcing what is loading at the calm pace", () => {
  indicatorPace.set("powerSave", true);
  act(() => root.render(<LoadingSpinner color="#888888" accessibilityLabel="Loading commits" />));
  const spinner = host.querySelector('[role="progressbar"]');
  indicatorPace.set("powerSave", false);
  expect(spinner?.getAttribute("aria-label")).toBe("Loading commits");
});

it.each([
  ["small", 20],
  ["large", 36],
  [14, 14],
] as const)("takes the box of the spinner it replaces: %s", (size, box) => {
  indicatorPace.set("setting", true);
  act(() => root.render(<LoadingSpinner color="#888888" size={size} />));
  const style = getComputedStyle(calmRing()!);
  expect([style.width, style.height]).toEqual([`${box}px`, `${box}px`]);
});
