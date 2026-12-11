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
  onLoad?: () => void;
  onPressOutsideContent?: () => void;
  onFitSwipe?: (step: -1 | 1) => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  wheelActivation?: "always" | "modifier";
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
  onLoad,
  onPressOutsideContent,
  onFitSwipe,
  style,
  testID = "zoomable-image",
  wheelActivation = "always",
}: ZoomableImageProps) {
  const [loaded, setLoaded] = useState<{ uri: string; size: ViewportSize } | null>(null);
  const resolvedSize = contentSize ?? (loaded && loaded.uri === uri ? loaded.size : null);
  const androidRaster =
    Platform.OS === "android" &&
    typeof uri === "string" &&
    (uri.startsWith("data:image/") ? !uri.startsWith("data:image/svg") : isRasterImagePath(uri));
  const source = useMemo(() => ({ uri }), [uri]);
  const [paintedUri, setPaintedUri] = useState<string | null>(null);
  const handleLoad = useCallback(() => {
    setPaintedUri(uri);
    onLoad?.();
  }, [onLoad, uri]);

  useEffect(() => {
    if (contentSize || androidRaster) return;
    let active = true;
    void (async () => {
      try {
        const size = await measureImage(uri);
        if (active) setLoaded({ uri, size });
      } catch {
        if (active) onError?.();
      }
    })();
    return () => {
      active = false;
    };
  }, [androidRaster, contentSize, onError, uri]);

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
        {androidRaster ? (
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
          resizeMethod={resolvedSize.width * resolvedSize.height <= 24_000_000 ? "none" : "auto"}
          onError={onError}
          onLoad={handleLoad}
          source={source}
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
