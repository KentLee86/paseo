import { useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";
import { Modal } from "@/components/ui/modal";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { StyleSheet } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Download from "lucide-react-native/icons/download";
import { useTranslation } from "react-i18next";
import { saveLightboxImage } from "@/attachments/save-lightbox-image";
import { useLightboxPreview, type ImageLightboxSource } from "./use-lightbox-preview";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { FLOATING_RAIL } from "@/components/ui/floating-control";
import { Icon } from "@/components/ui/icon";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { ToolbarChrome, ToolbarPill } from "@/components/ui/toolbar-chrome";
import { isWeb } from "@/constants/platform";
import { SPACING } from "@/styles/theme";
import { WindowChromeRootRegion } from "@/utils/desktop-window";
import { resolveFitSwipeStep, type ViewportSize } from "@/components/zoomable-viewport/geometry";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import { useGlobalOverlayLayer } from "@/lib/overlay-root";
import { WindowSafeArea } from "@/window-layout";

export type { ImageLightboxSource } from "./use-lightbox-preview";

interface AttachmentLightboxProps {
  source: ImageLightboxSource | null;
  onClose: () => void;
  gallery?: { index: number; count: number; select: (index: number) => void };
  selectionKey?: string;
  filmstrip?: ReactNode;
}

function LightboxTopRow({
  label,
  onClose,
  download,
}: {
  label: string;
  onClose: () => void;
  download?: { label: string; saving: boolean; onPress: () => void } | null;
}) {
  return (
    <View pointerEvents="box-none" style={styles.topRow} testID="attachment-lightbox-top-row">
      <ToolbarChrome bareChromeScope="header-island">
        {download ? (
          <ToolbarPill testID="attachment-lightbox-download-pill">
            <LightboxDownloadButton
              label={download.label}
              saving={download.saving}
              onPress={download.onPress}
            />
          </ToolbarPill>
        ) : null}
        <ToolbarPill testID="attachment-lightbox-close-pill">
          <LightboxCloseButton label={label} onClose={onClose} />
        </ToolbarPill>
      </ToolbarChrome>
    </View>
  );
}

const LIGHTBOX_FIT = { padding: SPACING[4], maxWidth: 960, maxHeight: 640 };

function LightboxDownloadButton({
  label,
  saving,
  onPress,
}: {
  label: string;
  saving: boolean;
  onPress: () => void;
}) {
  return (
    <ToolbarButton
      size="large"
      label={label}
      disabled={saving}
      onPress={onPress}
      testID="attachment-lightbox-download"
    >
      <Download color="white" size={18} style={saving ? styles.unavailableButton : undefined} />
    </ToolbarButton>
  );
}

function useFallbackStageGesture(
  enabled: boolean,
  onStep: (direction: -1 | 1) => void,
  onClose: () => void,
) {
  return useMemo(() => {
    if (!enabled || !Gesture?.Pan || !Gesture?.Tap || !Gesture?.Exclusive) return null;
    const pan = Gesture.Pan()
      .maxPointers(1)
      .activeOffsetX([-16, 16])
      .failOffsetY([-24, 24])
      .runOnJS(true)
      .onEnd((event, success) => {
        if (!success) return;
        const direction = resolveFitSwipeStep({ x: event.translationX, y: event.translationY });
        if (direction !== null) onStep(direction);
      });
    const tap = Gesture.Tap()
      .numberOfTaps(1)
      .runOnJS(true)
      .onEnd((_event, success) => {
        if (success) onClose();
      });
    return Gesture.Exclusive(pan, tap);
  }, [enabled, onClose, onStep]);
}

function LightboxStage({
  failed,
  url,
  selectionKey,
  index,
  count,
  contentSize,
  accessibilityLabel,
  errorText,
  onError,
  onClose,
  onStep,
}: {
  failed: boolean;
  url: string | null;
  selectionKey?: string;
  index: number;
  count: number;
  contentSize?: ViewportSize;
  accessibilityLabel: string;
  errorText: string;
  onError: () => void;
  onClose: () => void;
  onStep: (direction: -1 | 1) => void;
}) {
  const fallbackSwipeGesture = useFallbackStageGesture(
    !isWeb && count > 1 && (failed || !url),
    onStep,
    onClose,
  );
  const stageContent = (
    <View
      collapsable={fallbackSwipeGesture ? false : undefined}
      style={styles.imageStage}
      testID="attachment-lightbox-stage"
    >
      {failed ? <Text style={styles.errorText}>{errorText}</Text> : null}
      {!failed && url ? (
        <ZoomableImage
          key={selectionKey ?? index}
          accessibilityLabel={accessibilityLabel}
          contentSize={contentSize}
          fit={LIGHTBOX_FIT}
          minScale={0.25}
          panMode="free"
          onError={onError}
          onPressOutsideContent={onClose}
          onFitSwipe={count > 1 ? onStep : undefined}
          style={styles.imageViewport}
          testID="attachment-lightbox"
          uri={url}
        />
      ) : null}
    </View>
  );
  return fallbackSwipeGesture ? (
    <GestureDetector gesture={fallbackSwipeGesture}>{stageContent}</GestureDetector>
  ) : (
    stageContent
  );
}

function LightboxCloseButton({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <ToolbarButton size="large" label={label} onPress={onClose} testID="attachment-lightbox-close">
      <Icon name="close" bareTone="onDarkBackdrop" />
    </ToolbarButton>
  );
}

export function AttachmentLightbox({
  source,
  onClose,
  gallery,
  selectionKey,
  filmstrip,
}: AttachmentLightboxProps) {
  const { t } = useTranslation();
  const image = useLightboxPreview(source);
  const url = image.status === "ready" ? image.url : null;
  const contentSize = source?.type === "uri" ? source.contentSize : undefined;
  const [errored, setErrored] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ kind: "saved" | "failed"; text: string } | null>(
    null,
  );
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failed = errored || image.status === "failed";
  const readyAttachment = image.status === "ready" ? (image.attachment ?? null) : null;
  const panelActive = useRetainedPanelActive();
  const open = source !== null && panelActive;
  const modalLayer = useGlobalOverlayLayer("modal", open);

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    setErrored(false);
    setSaving(false);
    setSaveStatus(null);
    clearSaveTimer();
  }, [clearSaveTimer, source, url]);

  useEffect(() => clearSaveTimer, [clearSaveTimer]);

  const handleDownload = useCallback(() => {
    if (!url || failed || saving) return;
    setSaving(true);
    setSaveStatus(null);
    clearSaveTimer();
    void (async () => {
      try {
        await saveLightboxImage({ attachment: readyAttachment, uri: url });
        setSaveStatus({ kind: "saved", text: t("message.attachments.imageSaved") });
      } catch {
        setSaveStatus({ kind: "failed", text: t("message.attachments.imageDownloadFailed") });
      } finally {
        setSaving(false);
        saveTimerRef.current = setTimeout(() => {
          saveTimerRef.current = null;
          setSaveStatus(null);
        }, 2500);
      }
    })();
  }, [clearSaveTimer, failed, readyAttachment, saving, t, url]);

  const downloadControl = useMemo(
    () =>
      !failed && url
        ? { label: t("message.attachments.downloadImage"), saving, onPress: handleDownload }
        : null,
    [failed, handleDownload, saving, t, url],
  );

  // The image belongs to the panel that opened it and closes for good when that panel leaves the
  // screen. On web the Modal portals out of the hidden panel, and the hidden chat is frozen on the
  // next commit, so the lightbox must also unmount in this inactive commit (see MenuSurface).
  useEffect(() => {
    if (source !== null && !panelActive) onClose();
  }, [onClose, panelActive, source]);

  const handleOverlayKeyDown = useCallback(
    (event: KeyboardInputEvent) => {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return true;
    },
    [onClose],
  );
  const overlayHandle = useOverlayRegistration({
    keys: ["Escape"],
    active: open,
    layer: modalLayer,
    onKeyDown: handleOverlayKeyDown,
  });

  const handleImageError = useCallback(() => setErrored(true), []);
  const index = gallery?.index ?? 0;
  const count = gallery?.count ?? 1;
  const select = gallery?.select;
  const step = useCallback(
    (direction: -1 | 1) => {
      const next = index + direction;
      if (next >= 0 && next < count) select?.(next);
    },
    [count, index, select],
  );

  if (!open) {
    return null;
  }

  const imageStage = (
    <LightboxStage
      failed={failed}
      url={url}
      selectionKey={selectionKey}
      index={index}
      count={count}
      contentSize={contentSize}
      accessibilityLabel={t("composer.attachments.openImage")}
      errorText={t("message.attachments.imageLoadFailed")}
      onError={handleImageError}
      onClose={onClose}
      onStep={step}
    />
  );

  return (
    <Modal transparent animationType="fade" statusBarTranslucent visible onRequestClose={onClose}>
      <View style={styles.root}>
        {/* The modal draws over the whole window: its insets are the window's, not the ones left
            where the image was opened (inside a sheet tab, the bottom one is already spent). */}
        <WindowSafeArea>
          <WindowChromeRootRegion corners="both">
            <View ref={overlayHandle.ref} tabIndex={isWeb ? -1 : undefined} style={styles.root}>
              <Pressable
                testID="attachment-lightbox-backdrop"
                tabIndex={isWeb ? -1 : undefined}
                accessibilityRole="button"
                accessibilityLabel={t("message.attachments.dismissImage")}
                onPress={onClose}
                style={styles.backdrop}
              />
              <LightboxImageArea
                closeLabel={t("message.attachments.closeImage")}
                onClose={onClose}
                download={downloadControl}
                saveStatus={saveStatus}
              >
                {imageStage}
                {count > 1 ? (
                  <View pointerEvents="box-none" style={styles.galleryControls}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("message.attachments.previousImage")}
                      accessibilityState={{ disabled: index === 0 }}
                      // Native disabled controls let touches reach the dismiss backdrop.
                      disabled={isWeb && index === 0}
                      onPress={() => step(-1)}
                      style={[styles.galleryButton, index === 0 && styles.unavailableButton]}
                      testID="attachment-lightbox-previous"
                    >
                      <ChevronLeft color="white" size={24} />
                    </Pressable>
                    <Text style={styles.galleryCount} testID="attachment-lightbox-count">
                      {index + 1} / {count}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("message.attachments.nextImage")}
                      accessibilityState={{ disabled: index === count - 1 }}
                      disabled={isWeb && index === count - 1}
                      onPress={() => step(1)}
                      style={[
                        styles.galleryButton,
                        index === count - 1 && styles.unavailableButton,
                      ]}
                      testID="attachment-lightbox-next"
                    >
                      <ChevronRight color="white" size={24} />
                    </Pressable>
                  </View>
                ) : null}
                {filmstrip}
              </LightboxImageArea>
            </View>
          </WindowChromeRootRegion>
        </WindowSafeArea>
      </View>
    </Modal>
  );
}

function LightboxImageArea({
  closeLabel,
  onClose,
  download,
  saveStatus,
  children,
}: {
  closeLabel: string;
  onClose: () => void;
  download?: { label: string; saving: boolean; onPress: () => void } | null;
  saveStatus?: { kind: "saved" | "failed"; text: string } | null;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const style = useMemo(
    () => [
      styles.contentLayer,
      {
        paddingTop: insets.top,
        paddingRight: insets.right,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
      },
    ],
    [insets.bottom, insets.left, insets.right, insets.top],
  );
  return (
    <View pointerEvents="box-none" style={style}>
      <LightboxTopRow label={closeLabel} onClose={onClose} download={download} />
      {saveStatus ? (
        <View pointerEvents="none" style={styles.saveStatusRow}>
          <Text
            testID="attachment-lightbox-save-status"
            style={[
              styles.saveStatusBadge,
              saveStatus.kind === "failed" && styles.saveStatusBadgeFailed,
            ]}
          >
            {saveStatus.text}
          </Text>
        </View>
      ) : null}
      <View pointerEvents="box-none" style={styles.imageArea}>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  backdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.9)",
  },
  contentLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
    paddingHorizontal: FLOATING_RAIL,
    paddingTop: theme.spacing[2],
    flexShrink: 0,
  },
  saveStatusRow: {
    position: "absolute",
    top: 64,
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 10,
  },
  saveStatusBadge: {
    color: "white",
    backgroundColor: "rgba(0,0,0,0.82)",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
    borderRadius: 16,
    fontSize: theme.fontSize.sm,
    overflow: "hidden",
  },
  saveStatusBadgeFailed: {
    backgroundColor: "rgba(180,35,24,0.92)",
  },
  imageArea: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  imageStage: {
    flex: 1,
    minHeight: 0,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  imageViewport: {
    flex: 1,
    width: "100%",
    alignSelf: "center",
  },
  galleryControls: {
    flexShrink: 0,
    paddingVertical: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  galleryButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(0,0,0,0.76)",
    alignItems: "center",
    justifyContent: "center",
  },
  unavailableButton: { opacity: 0.4 },
  galleryCount: {
    color: "white",
    backgroundColor: "rgba(0,0,0,0.76)",
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: 12,
    fontSize: theme.fontSize.sm,
  },
  errorText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));
