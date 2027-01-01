// @vitest-environment jsdom

import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ImageQualityControl } from "./image-quality-control";
import { imageQuality } from "@/attachments/image-quality-preference";

vi.mock("@/attachments/image-quality-preference", async () => {
  const { createQualityPreference } = await import("@/attachments/image-quality");
  return {
    imageQuality: createQualityPreference({
      getItem: async () => "standard",
      setItem: async () => {},
    }),
  };
});
const keyboardHeight = vi.hoisted(() => vi.fn(() => 0));
vi.mock("@/keyboard/shift", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/keyboard/shift")>()),
  useSettledKeyboardHeight: keyboardHeight,
}));
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key.split(".").at(-1) }),
}));
vi.mock("@/components/ui/menu/menu-overlay", () => ({
  MenuOverlay: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? children : null,
  AnchoredSurface: ({ children }: { children: ReactNode }) => children,
}));
afterEach(cleanup);

it("shows only the current choice until tapped and honors the composer lock", async () => {
  const { rerender } = render(<ImageQualityControl disabled={false} />);
  const trigger = await screen.findByTestId("composer-image-quality");
  expect(trigger.textContent).toContain("standard");
  const badge = screen.getByTestId("composer-image-quality-badge");
  expect(trigger.contains(badge)).toBe(true);
  expect(badge.textContent).toContain("standard");
  expect(getComputedStyle(badge).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(getComputedStyle(badge).borderTopLeftRadius || getComputedStyle(badge).borderRadius).toBe(
    "12px",
  );
  expect(screen.queryByTestId("image-quality-low")).toBeNull();
  expect(screen.queryByTestId("image-quality-original")).toBeNull();
  keyboardHeight.mockReturnValue(280);
  rerender(<ImageQualityControl disabled={false} />);
  fireEvent.click(badge);
  expect(screen.queryByTestId("image-quality-low")).toBeNull();
  keyboardHeight.mockReturnValue(0);
  rerender(<ImageQualityControl disabled={false} />);
  fireEvent.click(await screen.findByTestId("image-quality-low"));
  expect(trigger.textContent).toContain("low");
  expect(badge.textContent).toContain("low");
  expect(screen.queryByTestId("image-quality-original")).toBeNull();
  rerender(<ImageQualityControl disabled />);
  fireEvent.click(badge);
  expect(screen.queryByTestId("image-quality-low")).toBeNull();
  expect(imageQuality.store.getState()).toBe("low");
});
