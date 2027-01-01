// @vitest-environment jsdom
import React, { act } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Explicitly load the native module because Vitest resolves .web.tsx before .tsx.
// @ts-expect-error TS5097: tsconfig omits allowImportingTsExtensions; Vite needs .tsx to skip index.web.tsx.
import { ZoomableViewport } from "./index.tsx";

interface MockPanHandlers {
  onBegin?: () => void;
  onTouchesDown?: (event: { numberOfTouches: number }) => void;
  onUpdate?: (event: { translationX: number; translationY: number }) => void;
  onEnd?: (event: { translationX: number; translationY: number }, success: boolean) => void;
}

interface MockPinchHandlers {
  onTouchesDown?: (event: { numberOfTouches: number }) => void;
  onTouchesUp?: (event: { numberOfTouches: number }) => void;
  onBegin?: (event: { numberOfPointers: number }) => void;
  onUpdate?: (event: {
    numberOfPointers: number;
    scale: number;
    focalX: number;
    focalY: number;
  }) => void;
  onFinalize?: () => void;
}

const gestureState = vi.hoisted(() => ({
  pan: {} as MockPanHandlers,
  pinch: {} as MockPinchHandlers,
  layoutHandlers: new Map<
    string,
    (event: { nativeEvent: { layout: { width: number; height: number } } }) => void
  >(),
  animatedStyles: [] as Array<() => { transform: Array<Record<string, number>> }>,
}));

vi.mock("react-native-unistyles", () => {
  const theme = {
    spacing: { 1: 4, 2: 8 },
    colors: { surface2: "#222", foregroundMuted: "#999", foreground: "#fff" },
  };
  return {
    StyleSheet: {
      create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
    },
    useUnistyles: () => ({ theme }),
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => true,
}));

vi.mock("@/components/ui/icon-button-chrome", () => ({
  iconButtonChromeGlyphSize: () => 16,
  iconButtonChromeStyle: ({ style }: { style?: unknown }) => style,
}));

vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({ children }: { children?: React.ReactNode }) => children,
  Gesture: {
    Pan: () => {
      const handlers: MockPanHandlers = {};
      gestureState.pan = handlers;
      const builder = {
        maxPointers: () => builder,
        onBegin: (fn: NonNullable<MockPanHandlers["onBegin"]>) => {
          handlers.onBegin = fn;
          return builder;
        },
        onTouchesDown: (fn: NonNullable<MockPanHandlers["onTouchesDown"]>) => {
          handlers.onTouchesDown = fn;
          return builder;
        },
        onUpdate: (fn: NonNullable<MockPanHandlers["onUpdate"]>) => {
          handlers.onUpdate = fn;
          return builder;
        },
        onEnd: (fn: NonNullable<MockPanHandlers["onEnd"]>) => {
          handlers.onEnd = fn;
          return builder;
        },
      };
      return builder;
    },
    Pinch: () => {
      const handlers: MockPinchHandlers = {};
      gestureState.pinch = handlers;
      const builder = {
        onTouchesDown: (fn: NonNullable<MockPinchHandlers["onTouchesDown"]>) => {
          handlers.onTouchesDown = fn;
          return builder;
        },
        onTouchesUp: (fn: NonNullable<MockPinchHandlers["onTouchesUp"]>) => {
          handlers.onTouchesUp = fn;
          return builder;
        },
        onBegin: (fn: NonNullable<MockPinchHandlers["onBegin"]>) => {
          handlers.onBegin = fn;
          return builder;
        },
        onUpdate: (fn: NonNullable<MockPinchHandlers["onUpdate"]>) => {
          handlers.onUpdate = fn;
          return builder;
        },
        onFinalize: (fn: NonNullable<MockPinchHandlers["onFinalize"]>) => {
          handlers.onFinalize = fn;
          return builder;
        },
      };
      return builder;
    },
    Tap: () => {
      const builder = {
        numberOfTaps: () => builder,
        onEnd: () => builder,
      };
      return builder;
    },
    Exclusive: () => ({}),
    Simultaneous: () => ({}),
  },
}));

vi.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: {
    View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
      React.createElement("div", { "data-testid": testID }, children),
  },
  runOnJS:
    <T extends (...args: never[]) => unknown>(fn: T) =>
    (...args: Parameters<T>) =>
      fn(...args),
  useSharedValue: <T,>(initial: T) => React.useRef({ value: initial }).current,
  useAnimatedStyle: (fn: () => { transform: Array<Record<string, number>> }) => {
    const ref = React.useRef(fn);
    ref.current = fn;
    React.useEffect(() => {
      const getter = () => ref.current();
      gestureState.animatedStyles.push(getter);
      return () => {
        const index = gestureState.animatedStyles.indexOf(getter);
        if (index >= 0) gestureState.animatedStyles.splice(index, 1);
      };
    }, []);
    return fn();
  },
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("react-native");
  function MockView({
    children,
    onLayout,
    testID,
  }: {
    children?: React.ReactNode;
    onLayout?: (event: { nativeEvent: { layout: { width: number; height: number } } }) => void;
    testID?: string;
  }) {
    if (testID && onLayout) gestureState.layoutHandlers.set(testID, onLayout);
    return React.createElement("div", { "data-testid": testID }, children);
  }
  function MockPressable({
    children,
    disabled,
    onPress,
    testID,
  }: {
    children?:
      | React.ReactNode
      | ((state: { hovered: boolean; pressed: boolean }) => React.ReactNode);
    disabled?: boolean;
    onPress?: () => void;
    testID?: string;
  }) {
    return React.createElement(
      "button",
      { type: "button", "data-testid": testID, disabled: Boolean(disabled), onClick: onPress },
      typeof children === "function" ? children({ hovered: false, pressed: false }) : children,
    );
  }
  return { ...actual, View: MockView, Pressable: MockPressable };
});

function readTransform() {
  let translateX = 0;
  let translateY = 0;
  let scale = 1;
  for (const evaluate of gestureState.animatedStyles) {
    for (const entry of evaluate().transform) {
      if ("translateX" in entry) translateX = entry.translateX;
      if ("translateY" in entry) translateY = entry.translateY;
      if ("scale" in entry) scale = entry.scale;
    }
  }
  return { scale, x: translateX, y: translateY };
}

function getButton(testID: string): HTMLButtonElement {
  const element = document.querySelector<HTMLButtonElement>(`[data-testid="${testID}"]`);
  if (!element) throw new Error(`button not found: ${testID}`);
  return element;
}

const CONTENT_SIZE = { width: 800, height: 1200 };

function mountViewport({
  onFitSwipe,
  panMode = "free",
}: {
  onFitSwipe?: (step: -1 | 1) => void;
  panMode?: "bounded" | "free";
} = {}) {
  const view = render(
    <ZoomableViewport
      contentSize={CONTENT_SIZE}
      minScale={0.25}
      maxScale={8}
      panMode={panMode}
      onFitSwipe={onFitSwipe}
      testID="viewport"
    >
      <div data-testid="content" />
    </ZoomableViewport>,
  );
  act(() => {
    gestureState.layoutHandlers.get("viewport")?.({
      nativeEvent: { layout: { width: 400, height: 600 } },
    });
  });
  return view;
}

function dragPan(translationX: number, translationY: number, touches = 1) {
  act(() => {
    gestureState.pan.onBegin?.();
    if (touches > 1) gestureState.pan.onTouchesDown?.({ numberOfTouches: touches });
    gestureState.pan.onUpdate?.({ translationX, translationY });
  });
  const during = readTransform();
  act(() => {
    gestureState.pan.onEnd?.({ translationX, translationY }, true);
  });
  return during;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  gestureState.pan = {};
  gestureState.pinch = {};
  gestureState.layoutHandlers.clear();
  gestureState.animatedStyles.length = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ZoomableViewport (native) free mode fit lock and swipes", () => {
  it("locks movement at fit scale and triggers fit swipes only for horizontal drags", () => {
    const onFitSwipe = vi.fn();
    mountViewport({ onFitSwipe });

    expect(getButton("zoomable-viewport-reset").disabled).toBe(true);

    expect(dragPan(-80, 5)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(onFitSwipe).toHaveBeenLastCalledWith(1);

    expect(dragPan(80, -5)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(onFitSwipe).toHaveBeenLastCalledWith(-1);

    expect(dragPan(10, 120)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(dragPan(-30, 0)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(onFitSwipe).toHaveBeenCalledTimes(2);
    expect(readTransform()).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it("keeps a single image locked at fit scale when onFitSwipe is absent", () => {
    mountViewport({ onFitSwipe: undefined });

    expect(dragPan(150, 90)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(readTransform()).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it("allows unbounded panning while zoomed in and restores fit lock and swipes when returning to fit", () => {
    const onFitSwipe = vi.fn();
    mountViewport({ onFitSwipe });

    act(() => {
      getButton("zoomable-viewport-zoom-in").click();
    });
    expect(readTransform().scale).toBeCloseTo(1.25, 4);
    expect(getButton("zoomable-viewport-reset").disabled).toBe(false);

    expect(dragPan(240, -180)).toEqual({ scale: 1.25, x: 240, y: -180 });
    expect(onFitSwipe).not.toHaveBeenCalled();

    act(() => {
      getButton("zoomable-viewport-zoom-out").click();
    });
    expect(readTransform()).toEqual({ scale: 1, x: 0, y: 0 });
    expect(getButton("zoomable-viewport-reset").disabled).toBe(true);

    expect(dragPan(-90, 0)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(onFitSwipe).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("allows unbounded panning while zoomed out and restores fit lock and swipes after reset", () => {
    const onFitSwipe = vi.fn();
    mountViewport({ onFitSwipe });

    act(() => {
      getButton("zoomable-viewport-zoom-out").click();
    });
    expect(readTransform().scale).toBeCloseTo(0.8, 4);
    expect(getButton("zoomable-viewport-reset").disabled).toBe(false);

    expect(dragPan(160, 90)).toEqual({ scale: 0.8, x: 160, y: 90 });
    expect(onFitSwipe).not.toHaveBeenCalled();

    act(() => {
      getButton("zoomable-viewport-reset").click();
    });
    expect(readTransform()).toEqual({ scale: 1, x: 0, y: 0 });
    expect(getButton("zoomable-viewport-reset").disabled).toBe(true);

    expect(dragPan(90, 0)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(onFitSwipe).toHaveBeenCalledExactlyOnceWith(-1);
  });

  it("ignores pinch focal translation at fit scale and suppresses swipes for multi-touch pans", () => {
    const onFitSwipe = vi.fn();
    mountViewport({ onFitSwipe });

    act(() => {
      gestureState.pinch.onTouchesDown?.({ numberOfTouches: 2 });
      gestureState.pinch.onBegin?.({ numberOfPointers: 2 });
      gestureState.pinch.onUpdate?.({ numberOfPointers: 2, scale: 1, focalX: 120, focalY: 180 });
      gestureState.pinch.onUpdate?.({ numberOfPointers: 2, scale: 1, focalX: 260, focalY: 320 });
      gestureState.pinch.onFinalize?.();
    });
    expect(readTransform()).toEqual({ scale: 1, x: 0, y: 0 });

    expect(dragPan(-100, 0, 2)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(onFitSwipe).not.toHaveBeenCalled();
  });
});
