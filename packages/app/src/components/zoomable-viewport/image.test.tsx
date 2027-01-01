// @vitest-environment jsdom
import React, { act } from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZoomableImage } from "./image";

interface MockImageHandlers {
  onLoad?: (event: { nativeEvent: { source: { width: number; height: number } } }) => void;
  onError?: () => void;
}

const mocks = vi.hoisted(() => ({
  getSize:
    vi.fn<
      (
        uri: string,
        success: (width: number, height: number) => void,
        failure?: (error: unknown) => void,
      ) => void
    >(),
  ensureAndroidLargeLightboxUri:
    vi.fn<(uri: string, width: number, height: number) => Promise<string | null>>(),
  handlers: new Map<string, MockImageHandlers>(),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => (typeof factory === "function" ? factory() : factory),
  },
  withUnistyles: <T,>(Component: T) => Component,
}));

vi.mock("expo-image", () => ({
  Image: () => null,
}));

vi.mock("@/attachments/image-thumbnails", () => ({
  ensureAndroidLargeLightboxUri: mocks.ensureAndroidLargeLightboxUri,
}));

vi.mock("./index", () => ({
  ZoomableViewport: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
}));

vi.mock("react-native", () => {
  const MockImage = Object.assign(
    ({
      source,
      resizeMethod,
      testID,
      onLoad,
      onError,
    }: {
      source?: { uri?: string };
      resizeMethod?: string;
      testID?: string;
      onLoad?: MockImageHandlers["onLoad"];
      onError?: MockImageHandlers["onError"];
    }) => {
      const key = testID ?? "probe-image";
      mocks.handlers.set(key, { onLoad, onError });
      return React.createElement("img", {
        "data-testid": key,
        "data-uri": source?.uri ?? "",
        "data-resize-method": resizeMethod ?? "",
      });
    },
    { getSize: mocks.getSize },
  );

  return {
    Platform: { OS: "android" },
    View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
      React.createElement("div", { "data-testid": testID }, children),
    Image: MockImage,
  };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ZoomableImage (Android)", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.getSize.mockReset();
    mocks.ensureAndroidLargeLightboxUri.mockReset();
  });

  afterEach(cleanup);

  it("renders file:// images <= 24 MP directly with resizeMethod=none", async () => {
    const uri = "file:///cache/paseo/photo-12mp.jpg";
    mocks.getSize.mockImplementation((_target, success) => {
      success(4000, 3000);
    });

    const view = render(<ZoomableImage uri={uri} />);

    const img = await view.findByTestId("zoomable-image-image");
    expect(mocks.getSize).toHaveBeenCalledWith(uri, expect.any(Function), expect.any(Function));
    expect(img.getAttribute("data-uri")).toBe(uri);
    expect(img.getAttribute("data-resize-method")).toBe("none");
    expect(mocks.ensureAndroidLargeLightboxUri).not.toHaveBeenCalled();
  });

  it("switches > 24 MP file:// images from auto fallback to generated large display copy", async () => {
    const uri = "file:///cache/paseo/photo-30mp.jpg";
    const largeUri = "file:///cache/paseo-image-thumbs/large_abc.large.jpg";
    const pending = deferred<string | null>();
    mocks.getSize.mockImplementation((_target, success) => {
      success(6000, 5000);
    });
    mocks.ensureAndroidLargeLightboxUri.mockReturnValue(pending.promise);

    const view = render(<ZoomableImage uri={uri} />);

    const initialImg = await view.findByTestId("zoomable-image-image");
    expect(initialImg.getAttribute("data-uri")).toBe(uri);
    expect(initialImg.getAttribute("data-resize-method")).toBe("auto");
    expect(mocks.ensureAndroidLargeLightboxUri).toHaveBeenCalledWith(uri, 6000, 5000);

    await act(async () => {
      pending.resolve(largeUri);
      await pending.promise;
    });

    await waitFor(() => {
      const updated = view.getByTestId("zoomable-image-image");
      expect(updated.getAttribute("data-uri")).toBe(largeUri);
      expect(updated.getAttribute("data-resize-method")).toBe("none");
    });
  });

  it("falls back to original URI with resizeMethod=auto when large display fails to load", async () => {
    const uri = "file:///cache/paseo/photo-30mp-err.jpg";
    const largeUri = "file:///cache/paseo-image-thumbs/large_err.large.jpg";
    const onError = vi.fn();
    mocks.getSize.mockImplementation((_target, success) => {
      success(6000, 5000);
    });
    mocks.ensureAndroidLargeLightboxUri.mockResolvedValue(largeUri);

    const view = render(<ZoomableImage uri={uri} onError={onError} />);

    await waitFor(() => {
      expect(view.getByTestId("zoomable-image-image").getAttribute("data-uri")).toBe(largeUri);
    });

    act(() => {
      mocks.handlers.get("zoomable-image-image")?.onError?.();
    });

    await waitFor(() => {
      const fallbackImg = view.getByTestId("zoomable-image-image");
      expect(fallbackImg.getAttribute("data-uri")).toBe(uri);
      expect(fallbackImg.getAttribute("data-resize-method")).toBe("auto");
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it("keeps resizeMethod=auto for > 24 MP https:// images without calling getSize or large generator", async () => {
    const uri = "https://example.com/huge-30mp.jpg";

    const view = render(<ZoomableImage uri={uri} />);

    const probe = await view.findByTestId("probe-image");
    expect(mocks.getSize).not.toHaveBeenCalled();
    expect(mocks.ensureAndroidLargeLightboxUri).not.toHaveBeenCalled();
    expect(probe.getAttribute("data-uri")).toBe(uri);

    act(() => {
      mocks.handlers.get("probe-image")?.onLoad?.({
        nativeEvent: { source: { width: 6000, height: 5000 } },
      });
    });

    const img = await view.findByTestId("zoomable-image-image");
    expect(img.getAttribute("data-uri")).toBe(uri);
    expect(img.getAttribute("data-resize-method")).toBe("auto");
    expect(mocks.ensureAndroidLargeLightboxUri).not.toHaveBeenCalled();
  });
});
