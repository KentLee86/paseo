import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import type { AttachmentPreviewUrl } from "@/attachments/use-attachment-preview-url";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { AttachmentLightbox, type ImageLightboxSource } from "./attachment-lightbox";

const { imageMetadata, useAttachmentPreviewUrlMock, saveLightboxImageMock } = vi.hoisted(() => {
  const hoistedImageMetadata: AttachmentMetadata = {
    id: "img-1",
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: "img-1",
    fileName: "img-1.png",
    byteSize: 42,
    createdAt: 1,
  };

  return {
    imageMetadata: hoistedImageMetadata,
    useAttachmentPreviewUrlMock: vi.fn<
      (metadata: AttachmentMetadata | null) => AttachmentPreviewUrl
    >(() => ({ status: "ready", url: "blob:preview" })),
    saveLightboxImageMock: vi.fn(async () => ({
      savedTo: "gallery" as const,
      location: "content://media/external/images/media/1",
      fileName: "img-1.png",
    })),
  };
});
const attachmentSource: ImageLightboxSource = { type: "attachment", metadata: imageMetadata };
const assistantImageSource: ImageLightboxSource = {
  type: "uri",
  uri: "blob:assistant-image",
};

vi.mock("react-native-unistyles", async () => {
  const { lightTheme } = await vi.importActual<typeof import("@/styles/theme")>("@/styles/theme");
  return {
    StyleSheet: {
      create: (factory: unknown) => (typeof factory === "function" ? factory(lightTheme) : factory),
    },
    useUnistyles: () => ({ theme: lightTheme }),
    withUnistyles: <T,>(Component: T) => Component,
  };
});

const platform = vi.hoisted(() => ({ isWeb: true, isNative: false, isAndroid: false }));
const gestureState = vi.hoisted(() => ({
  panEnd: null as
    | ((event: { translationX: number; translationY: number }, success: boolean) => void)
    | null,
  tapEnd: null as ((event: unknown, success: boolean) => void) | null,
}));
vi.mock("@/constants/platform", () => platform);

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "message.attachments.closeImage": "Close image",
        "message.attachments.dismissImage": "Dismiss image",
        "message.attachments.downloadImage": "Download image",
        "message.attachments.imageSaved": "Saved to gallery",
        "message.attachments.imageDownloadFailed": "Couldn't save image",
        "message.attachments.imageLoadFailed": "Couldn't load image",
      })[key] ?? key,
  }),
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("@/window-layout", () => ({
  WindowSafeArea: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "gesture-handler-root" }, children),
  GestureDetector: ({ children }: { children?: React.ReactNode }) => children,
  Gesture: {
    Pan() {
      const chain = {
        maxPointers: () => chain,
        activeOffsetX: () => chain,
        failOffsetY: () => chain,
        runOnJS: () => chain,
        onEnd(
          cb: (event: { translationX: number; translationY: number }, success: boolean) => void,
        ) {
          gestureState.panEnd = cb;
          return chain;
        },
      };
      return chain;
    },
    Tap() {
      const chain = {
        numberOfTaps: () => chain,
        runOnJS: () => chain,
        onEnd(cb: (event: unknown, success: boolean) => void) {
          gestureState.tapEnd = cb;
          return chain;
        },
      };
      return chain;
    },
    Exclusive: (...gestures: unknown[]) => gestures,
  },
}));

vi.mock("@/components/zoomable-viewport/image", () => ({
  ZoomableImage: (props: Record<string, unknown>) =>
    React.createElement("div", {
      "data-testid": `${String(props.testID)}-image`,
      "data-source": props.uri,
      "data-min-scale": props.minScale,
      "data-pan-mode": props.panMode,
      role: "img",
    }),
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("react-native");
  const Modal = ({ visible = true, children }: { visible?: boolean; children?: React.ReactNode }) =>
    visible ? React.createElement("div", { "data-testid": "lightbox-modal" }, children) : null;
  // Keep native touch handling separate from the accessibility state, which RN Web
  // also uses to disable clicks. Leave the web implementation intact for web tests.
  function NativePressable({
    testID,
    disabled,
    accessibilityState,
    onPress,
    children,
  }: {
    testID?: string;
    disabled?: boolean;
    accessibilityState?: { disabled?: boolean };
    onPress?: () => void;
    children?: React.ReactNode;
  }) {
    return (
      <button
        type="button"
        data-testid={testID}
        disabled={disabled}
        aria-disabled={accessibilityState?.disabled}
        onClick={onPress}
      >
        {children}
      </button>
    );
  }
  return {
    ...actual,
    Modal,
    get Pressable() {
      return platform.isWeb ? actual.Pressable : NativePressable;
    },
  };
});

vi.mock("@/attachments/use-attachment-preview-url", () => ({
  useAttachmentPreviewUrl: (metadata: AttachmentMetadata | null) =>
    useAttachmentPreviewUrlMock(metadata),
}));

vi.mock("@/attachments/use-daemon-uploaded-image", () => ({
  useDaemonUploadedImage: () => null,
}));

vi.mock("@/attachments/service", () => ({
  persistAttachmentFromBytes: vi.fn(),
}));

vi.mock("@/attachments/save-lightbox-image", () => ({
  saveLightboxImage: saveLightboxImageMock,
}));

const gallery = { index: 0, count: 2, select: vi.fn() };
const filmstripContent = <div data-testid="test-filmstrip" />;

let root: Root | null = null;
let container: HTMLElement | null = null;

beforeEach(() => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  dom.window.requestAnimationFrame = vi.fn(() => 1);
  dom.window.cancelAnimationFrame = vi.fn();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("HTMLElement", dom.window.HTMLElement);
  vi.stubGlobal("Node", dom.window.Node);
  vi.stubGlobal("navigator", dom.window.navigator);

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAttachmentPreviewUrlMock.mockReturnValue({ status: "ready", url: "blob:preview" });
  saveLightboxImageMock.mockReset();
  saveLightboxImageMock.mockResolvedValue({
    savedTo: "gallery",
    location: "content://media/external/images/media/1",
    fileName: "img-1.png",
  });
});

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
  }
  root = null;
  container = null;
  platform.isWeb = true;
  platform.isNative = false;
  vi.unstubAllGlobals();
});

function render(element: React.ReactElement) {
  act(() => {
    root?.render(<CoreRegistriesProvider>{element}</CoreRegistriesProvider>);
  });
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
}

function queryByTestId(testID: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testID}"]`);
}

describe("AttachmentLightbox", () => {
  it("renders nothing when the source is null", () => {
    render(<AttachmentLightbox source={null} onClose={vi.fn()} />);

    expect(queryByTestId("attachment-lightbox-backdrop")).toBeNull();
    expect(queryByTestId("attachment-lightbox-image")).toBeNull();
  });

  it("renders the image when metadata is provided", () => {
    render(<AttachmentLightbox source={attachmentSource} onClose={vi.fn()} />);

    const image = queryByTestId("attachment-lightbox-image");
    expect(image).not.toBeNull();
    expect(image?.getAttribute("data-source")).toBe("blob:preview");
  });

  it("opens an Android photo from the managed file without a Base64 preview", () => {
    platform.isAndroid = true;
    try {
      const metadata = {
        ...imageMetadata,
        storageType: "native-file" as const,
        storageKey: "/cache/photo.jpg",
      };
      render(<AttachmentLightbox source={{ type: "attachment", metadata }} onClose={vi.fn()} />);
      expect(queryByTestId("attachment-lightbox-image")?.getAttribute("data-source")).toBe(
        "file:///cache/photo.jpg",
      );
      expect(useAttachmentPreviewUrlMock).toHaveBeenLastCalledWith(null);
    } finally {
      platform.isAndroid = false;
    }
  });

  it("renders a direct timeline image without resolving attachment storage", () => {
    render(<AttachmentLightbox source={assistantImageSource} onClose={vi.fn()} />);

    const image = queryByTestId("attachment-lightbox-image");
    expect(image?.getAttribute("data-source")).toBe("blob:assistant-image");
    expect(useAttachmentPreviewUrlMock).toHaveBeenLastCalledWith(null);
  });

  it("allows shrinking below fit and keeps the filmstrip outside the clipped image stage", () => {
    render(
      <AttachmentLightbox
        source={assistantImageSource}
        onClose={vi.fn()}
        gallery={gallery}
        filmstrip={filmstripContent}
      />,
    );
    const stage = queryByTestId("attachment-lightbox-stage")!;
    const image = queryByTestId("attachment-lightbox-image")!;
    const filmstrip = queryByTestId("test-filmstrip")!;
    expect(Number(image.getAttribute("data-min-scale"))).toBeLessThan(1);
    expect(image.getAttribute("data-pan-mode")).toBe("free");
    expect(stage.contains(image)).toBe(true);
    expect(stage.contains(filmstrip)).toBe(false);
    expect(stage.parentElement).toBe(filmstrip.parentElement);
  });

  it("moves between images without closing, including when the middle image fails", () => {
    const onClose = vi.fn();
    function Gallery() {
      const [index, select] = React.useState(0);
      const source: ImageLightboxSource =
        index === 1 ? attachmentSource : { type: "uri", uri: `blob:image-${index}` };
      return (
        <AttachmentLightbox
          source={source}
          onClose={onClose}
          gallery={{ index, count: 3, select }}
        />
      );
    }
    const previous = () => queryByTestId("attachment-lightbox-previous")!;
    const next = () => queryByTestId("attachment-lightbox-next")!;
    const position = () => queryByTestId("attachment-lightbox-count")?.textContent;
    useAttachmentPreviewUrlMock.mockReturnValue({ status: "failed" });
    render(<Gallery />);
    expect(position()).toBe("1 / 3");
    expect(previous().getAttribute("aria-disabled")).toBe("true");
    click(next());
    expect(position()).toBe("2 / 3");
    expect(document.body.textContent).toContain("Couldn't load image");
    click(next());
    expect(position()).toBe("3 / 3");
    expect(next().getAttribute("aria-disabled")).toBe("true");
    expect(queryByTestId("attachment-lightbox-image")?.getAttribute("data-source")).toBe(
      "blob:image-2",
    );
    click(previous());
    expect(position()).toBe("2 / 3");
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    { pair: { index: 0, count: 2, select: vi.fn() }, boundary: "previous", available: "next" },
    { pair: { index: 1, count: 2, select: vi.fn() }, boundary: "next", available: "previous" },
  ])(
    "keeps the native $boundary button touchable at the boundary without closing",
    ({ pair, boundary, available }) => {
      platform.isWeb = false;
      platform.isNative = true;
      const onClose = vi.fn();
      const { index, select } = pair;
      render(<AttachmentLightbox source={assistantImageSource} onClose={onClose} gallery={pair} />);

      const button = queryByTestId(`attachment-lightbox-${boundary}`)!;
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.hasAttribute("disabled")).toBe(false);
      click(button);
      expect(select).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();

      click(queryByTestId(`attachment-lightbox-${available}`)!);
      expect(select).toHaveBeenCalledExactlyOnceWith(1 - index);
      expect(onClose).not.toHaveBeenCalled();
      click(queryByTestId("attachment-lightbox-backdrop")!);
      expect(onClose).toHaveBeenCalledTimes(1);
    },
  );

  it("calls onClose when the backdrop is pressed", () => {
    const onClose = vi.fn();
    render(<AttachmentLightbox source={attachmentSource} onClose={onClose} />);

    const backdrop = queryByTestId("attachment-lightbox-backdrop");
    expect(backdrop).not.toBeNull();
    click(backdrop!);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when the close button is pressed", () => {
    const onClose = vi.fn();
    render(<AttachmentLightbox source={attachmentSource} onClose={onClose} />);

    const closeButton = document.querySelector(
      '[aria-label="Close image"][data-testid="attachment-lightbox-close"]',
    );
    expect(closeButton).not.toBeNull();
    click(closeButton!);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows error text when the preview URL fails to resolve", () => {
    useAttachmentPreviewUrlMock.mockReturnValue({ status: "failed" });
    render(<AttachmentLightbox source={attachmentSource} onClose={vi.fn()} />);

    expect(queryByTestId("attachment-lightbox-image")).toBeNull();
    expect(document.body.textContent ?? "").toContain("Couldn't load image");
  });

  it("shows neither the image nor an error while the preview URL resolves", () => {
    useAttachmentPreviewUrlMock.mockReturnValue({ status: "loading" });
    render(<AttachmentLightbox source={attachmentSource} onClose={vi.fn()} />);

    expect(queryByTestId("attachment-lightbox-image")).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("Couldn't load image");
  });

  it("shows download button only when ready and displays saved/failed status badges", async () => {
    useAttachmentPreviewUrlMock.mockReturnValue({ status: "loading" });
    render(<AttachmentLightbox source={attachmentSource} onClose={vi.fn()} />);
    expect(queryByTestId("attachment-lightbox-download")).toBeNull();

    useAttachmentPreviewUrlMock.mockReturnValue({ status: "failed" });
    render(<AttachmentLightbox source={attachmentSource} onClose={vi.fn()} />);
    expect(queryByTestId("attachment-lightbox-download")).toBeNull();

    useAttachmentPreviewUrlMock.mockReturnValue({ status: "ready", url: "blob:preview" });
    render(<AttachmentLightbox source={attachmentSource} onClose={vi.fn()} />);
    const button = queryByTestId("attachment-lightbox-download");
    expect(button).not.toBeNull();

    await act(async () => {
      click(button!);
      await Promise.resolve();
    });
    expect(saveLightboxImageMock).toHaveBeenCalledWith({
      attachment: imageMetadata,
      uri: "blob:preview",
    });
    expect(queryByTestId("attachment-lightbox-save-status")?.textContent).toBe("Saved to gallery");

    saveLightboxImageMock.mockRejectedValueOnce(new Error("disk full"));
    await act(async () => {
      click(queryByTestId("attachment-lightbox-download")!);
      await Promise.resolve();
    });
    expect(queryByTestId("attachment-lightbox-save-status")?.textContent).toBe(
      "Couldn't save image",
    );
  });

  it("allows horizontal swipe and tap-to-close on failed native lightbox images", () => {
    const select = vi.fn();
    const onClose = vi.fn();
    gestureState.panEnd = null;
    gestureState.tapEnd = null;
    platform.isWeb = false;
    try {
      useAttachmentPreviewUrlMock.mockReturnValue({ status: "failed" });
      render(
        <AttachmentLightbox
          source={attachmentSource}
          onClose={onClose}
          gallery={{ index: 1, count: 3, select }}
        />,
      );

      expect(gestureState.panEnd).not.toBeNull();
      expect(gestureState.tapEnd).not.toBeNull();

      act(() => {
        gestureState.panEnd?.({ translationX: -80, translationY: 5 }, true);
        gestureState.panEnd?.({ translationX: 80, translationY: 5 }, true);
        gestureState.panEnd?.({ translationX: 10, translationY: 80 }, true);
      });
      expect(select.mock.calls).toEqual([[2], [0]]);

      act(() => {
        gestureState.tapEnd?.({}, true);
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      platform.isWeb = true;
    }
  });

  it("closes on Escape key on web", () => {
    const onClose = vi.fn();
    render(<AttachmentLightbox source={attachmentSource} onClose={onClose} />);

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
