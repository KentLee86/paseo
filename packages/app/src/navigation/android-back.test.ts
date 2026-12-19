// @vitest-environment jsdom
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { installAndroidExitConfirmation, useAndroidBack, useFileTabBack } from "./android-back";

const { listeners, alert, exitApp, platform } = vi.hoisted(() => ({
  listeners: new Set<() => boolean>(),
  alert: vi.fn(),
  exitApp: vi.fn(),
  platform: { isAndroid: true },
}));
vi.mock("@/constants/platform", () => platform);
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("react-native", () => ({
  Alert: { alert },
  BackHandler: {
    exitApp,
    addEventListener: (_event: string, listener: () => boolean) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  },
}));
const focused = {
  isRouteFocused: true,
  hasWorkspace: true,
  paneFocusSuspended: false,
  isMobile: true,
  isExplorerSidebarShowing: false,
};
function back() {
  return [...listeners].toReversed().some((handle) => handle());
}
function tab(kind: WorkspaceTabDescriptor["kind"]) {
  return { tabId: "visible", target: { kind } } as WorkspaceTabDescriptor;
}
afterEach(() => {
  cleanup();
  alert.mock.calls.at(-1)?.[3].onDismiss();
  listeners.clear();
  vi.clearAllMocks();
  platform.isAndroid = true;
});
it("confirms only an unhandled back and does not stack dialogs", () => {
  installAndroidExitConfirmation();
  const router = () => true;
  listeners.add(router);
  expect(back()).toBe(true);
  expect(alert).not.toHaveBeenCalled();
  listeners.delete(router);
  back();
  back();
  expect(alert).toHaveBeenCalledTimes(1);
  expect(exitApp).not.toHaveBeenCalled();
  alert.mock.calls[0][2][0].onPress();
  expect(exitApp).not.toHaveBeenCalled();
  back();
  alert.mock.calls[1][3].onDismiss();
  back();
  alert.mock.calls[2][2][1].onPress();
  expect(exitApp).toHaveBeenCalledTimes(1);
});
it.each(["file", "files", "working_diff", "commit_diff", "changes_tree"] as const)(
  "closes %s through the guard before exiting",
  async (kind) => {
    installAndroidExitConfirmation();
    const close = vi.fn(async (_id: string) => {});
    const file = renderHook(() => useFileTabBack(tab(kind), focused, close));
    const dismiss = vi.fn();
    const overlay = renderHook(() => useAndroidBack(true, dismiss));
    back();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    overlay.unmount();
    back();
    back();
    expect(close).toHaveBeenCalledExactlyOnceWith("visible");
    await Promise.resolve();
    back();
    expect(close).toHaveBeenCalledTimes(2);
    expect(alert).not.toHaveBeenCalled();
    file.unmount();
    back();
    expect(alert).toHaveBeenCalledOnce();
  },
);
it("leaves hidden tabs, compact explorer, non-file tabs and other platforms alone", () => {
  const close = vi.fn(async () => {});
  renderHook(() => useFileTabBack(tab("agent"), focused, close));
  renderHook(() => useFileTabBack(tab("file"), { ...focused, isRouteFocused: false }, close));
  renderHook(() =>
    useFileTabBack(tab("file"), { ...focused, isExplorerSidebarShowing: true }, close),
  );
  platform.isAndroid = false;
  installAndroidExitConfirmation();
  renderHook(() => useFileTabBack(tab("file"), focused, close));
  expect(back()).toBe(false);
  expect(close).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
});
