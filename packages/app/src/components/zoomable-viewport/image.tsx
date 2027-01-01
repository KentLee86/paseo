import { useCallback, useEffect, useMemo, useState } from "react";
import { Image } from "expo-image";
import {
  Image as NativeImage,
  Platform,
  View,
  type ImageLoadEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { isRasterImagePath } from "@/attachments/file-types";
import { LIGHTBOX_MAX_PIXELS } from "@/attachments/image-cache-policy";
import { ensureAndroidLargeLightboxUri } from "@/attachments/image-thumbnails";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { ViewportFitOptions, ViewportSize } from "./geometry";
import { measureImage } from "./image-size";
import { ZoomableViewport } from "./index";
import type { ZoomableViewportAction } from "./types";

// Expo Image draws SVG as well as raster images; React Native's Image cannot draw SVG on native.
const ViewportImage = withUnistyles(Image);

interface ZoomableImageProps {
  uri: string;
  accessibilityLabel?: string;
  actions?: ZoomableViewportAction[];
  contentSize?: ViewportSize;
  fit?: ViewportFitOptions;
  maxScale?: number;
  minScale?: number;
  panMode?: "bounded" | "free";
  onError?: () => void;
  onPressOutsideContent?: () => void;
  onFitSwipe?: (step: -1 | 1) => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  wheelActivation?: "always" | "modifier";
}

function isAndroidRasterUri(uri: string): boolean {
  if (Platform.OS !== "android" || typeof uri !== "string") return false;
  return uri.startsWith("data:image/") ? !uri.startsWith("data:image/svg") : isRasterImagePath(uri);
}

function useAndroidFileSizeProbe(
  uri: string,
  enabled: boolean,
  onResolved: (uri: string, size: ViewportSize) => void,
): boolean {
  const [failedUri, setFailedUri] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    NativeImage.getSize(
      uri,
      (width, height) => {
        if (!active) return;
        if (width > 0 && height > 0) {
          onResolved(uri, { width, height });
        } else {
          setFailedUri(uri);
        }
      },
      () => {
        if (active) setFailedUri(uri);
      },
    );
    return () => {
      active = false;
    };
  }, [enabled, onResolved, uri]);
  return failedUri === uri;
}

function useAndroidLargeDisplay(
  uri: string,
  resolvedSize: ViewportSize | null,
  androidRaster: boolean,
): {
  displayUri: string;
  resizeMethod: "none" | "auto";
  clearLargeDisplay: () => void;
} {
  const exceedsNativeLimit =
    androidRaster &&
    resolvedSize !== null &&
    resolvedSize.width * resolvedSize.height > LIGHTBOX_MAX_PIXELS;
  const enabled = exceedsNativeLimit && uri.startsWith("file://");
  const [largeDisplay, setLargeDisplay] = useState<{ sourceUri: string; uri: string } | null>(null);
  useEffect(() => {
    if (!enabled || !resolvedSize) return;
    let active = true;
    void (async () => {
      try {
        const nextUri = await ensureAndroidLargeLightboxUri(
          uri,
          resolvedSize.width,
          resolvedSize.height,
        );
        if (active && nextUri) setLargeDisplay({ sourceUri: uri, uri: nextUri });
      } catch {
        // Keep the original URI with native auto-resizing fallback.
      }
    })();
    return () => {
      active = false;
    };
  }, [enabled, resolvedSize, uri]);

  const displayUri = largeDisplay && largeDisplay.sourceUri === uri ? largeDisplay.uri : uri;
  const clearLargeDisplay = useCallback(() => setLargeDisplay(null), []);
  return {
    displayUri,
    resizeMethod: !exceedsNativeLimit || displayUri !== uri ? "none" : "auto",
    clearLargeDisplay,
  };
}

function useNonAndroidMeasure(
  uri: string,
  enabled: boolean,
  onResolved: (uri: string, size: ViewportSize) => void,
  onError?: () => void,
): void {
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void (async () => {
      try {
        const size = await measureImage(uri);
        if (active) onResolved(uri, size);
      } catch {
        if (active) onError?.();
      }
    })();
    return () => {
      active = false;
    };
  }, [enabled, onError, onResolved, uri]);
}

export function ZoomableImage({
  uri,
  accessibilityLabel,
  actions,
  contentSize,
  fit,
  maxScale,
  minScale = 1,
  panMode = "bounded",
  onError,
  onPressOutsideContent,
  onFitSwipe,
  style,
  testID = "zoomable-image",
  wheelActivation = "always",
}: ZoomableImageProps) {
  const [loaded, setLoaded] = useState<{ uri: string; size: ViewportSize } | null>(null);
  const resolvedSize = contentSize ?? (loaded && loaded.uri === uri ? loaded.size : null);
  const androidRaster = isAndroidRasterUri(uri);
  const androidFileRaster = androidRaster && uri.startsWith("file://");
  const source = useMemo(() => ({ uri }), [uri]);
  const [paintedUri, setPaintedUri] = useState<string | null>(null);
  const handleLoad = useCallback(() => setPaintedUri(uri), [uri]);
  const handleSizeResolved = useCallback((targetUri: string, size: ViewportSize) => {
    setLoaded({ uri: targetUri, size });
  }, []);
  const sizeProbeFailed = useAndroidFileSizeProbe(
    uri,
    !contentSize && androidFileRaster,
    handleSizeResolved,
  );
  const {
    displayUri: effectiveDisplayUri,
    resizeMethod: androidResizeMethod,
    clearLargeDisplay,
  } = useAndroidLargeDisplay(uri, resolvedSize, androidRaster);
  const displaySource = useMemo(
    () => (effectiveDisplayUri === uri ? source : { uri: effectiveDisplayUri }),
    [effectiveDisplayUri, source, uri],
  );
  const handleDisplayError = useCallback(() => {
    if (effectiveDisplayUri !== uri) {
      clearLargeDisplay();
      return;
    }
    onError?.();
  }, [clearLargeDisplay, effectiveDisplayUri, onError, uri]);

  useNonAndroidMeasure(uri, !contentSize && !androidRaster, handleSizeResolved, onError);

  // Paint nothing until the image can be fitted: an unfitted image fills the whole area for the
  // frames before the size arrives, then jumps to its fitted box. Then keep the viewport, toolbar
  // included, hidden until the image itself has loaded, so they appear together.
  const handleNativeLoad = useCallback(
    ({ nativeEvent }: ImageLoadEvent) => {
      const { width, height } = nativeEvent.source;
      if (width > 0 && height > 0) {
        setLoaded({ uri, size: { width, height } });
      } else {
        console.warn("[ZoomableImage] Native image loaded without dimensions");
        onError?.();
      }
    },
    [onError, uri],
  );

  if (!resolvedSize) {
    return (
      <View style={[styles.root, style]} testID={testID}>
        {androidRaster && (!androidFileRaster || sizeProbeFailed) ? (
          <NativeImage
            onError={onError}
            onLoad={handleNativeLoad}
            source={source}
            style={[styles.image, styles.loading]}
          />
        ) : null}
      </View>
    );
  }

  return (
    <ZoomableViewport
      accessibilityLabel={accessibilityLabel}
      actions={actions}
      contentSize={resolvedSize}
      fit={fit}
      maxScale={maxScale}
      minScale={minScale}
      panMode={panMode}
      onPressOutsideContent={onPressOutsideContent}
      onFitSwipe={onFitSwipe}
      style={[style, paintedUri !== uri && styles.loading]}
      testID={testID}
      wheelActivation={wheelActivation}
    >
      {androidRaster ? (
        <NativeImage
          resizeMode="contain"
          resizeMethod={androidResizeMethod}
          onError={handleDisplayError}
          onLoad={handleLoad}
          source={displaySource}
          style={styles.image}
          testID={`${testID}-image`}
        />
      ) : (
        <ViewportImage
          // Expo Image leaves web draggable unset, so <img> starts a native browser drag that
          // cancels pointer panning; disabling it here keeps pointer events intact for context menus.
          draggable={false}
          // No transition, so the image appears together with its toolbar.
          transition={null}
          // The viewport already fits the image's aspect ratio. On Android, fill selects
          // Expo Image's bitmap size cap while preserving detail below that cap for zoom.
          contentFit={Platform.OS === "android" ? "fill" : "contain"}
          onError={onError}
          onLoad={handleLoad}
          source={source}
          style={styles.image}
          testID={`${testID}-image`}
        />
      )}
    </ZoomableViewport>
  );
}

const styles = StyleSheet.create(() => ({
  root: { flex: 1, minHeight: 0 },
  image: { width: "100%", height: "100%" },
  loading: { opacity: 0 },
}));
