import { useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";
import { Modal } from "@/components/ui/modal";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useTranslation } from "react-i18next";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AttachmentMetadata } from "@/attachments/types";
import { useDaemonUploadedImage } from "@/attachments/use-daemon-uploaded-image";
import {
  type AttachmentPreviewUrl,
  useAttachmentPreviewUrl,
} from "@/attachments/use-attachment-preview-url";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { FLOATING_RAIL } from "@/components/ui/floating-control";
import { Icon } from "@/components/ui/icon";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { ToolbarChrome, ToolbarPill } from "@/components/ui/toolbar-chrome";
import { isWeb } from "@/constants/platform";
import { SPACING } from "@/styles/theme";
import { WindowChromeRootRegion } from "@/utils/desktop-window";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import type { ViewportSize } from "@/components/zoomable-viewport/geometry";
import { useGlobalOverlayLayer } from "@/lib/overlay-root";
import { WindowSafeArea } from "@/window-layout";
import type { DaemonUploadedImageAttachment } from "@/types/stream";

export type ImageLightboxSource =
  | { type: "attachment"; metadata: AttachmentMetadata }
  | {
      type: "upload";
      image: DaemonUploadedImageAttachment;
      client?: Pick<DaemonClient, "readFile"> | null;
      serverId?: string;
    }
  | { type: "uri"; uri: string; contentSize?: ViewportSize };

interface AttachmentLightboxProps {
  source: ImageLightboxSource | null;
  onClose: () => void;
  gallery?: { index: number; count: number; select: (index: number) => void };
}

function LightboxTopRow({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <View pointerEvents="box-none" style={styles.topRow} testID="attachment-lightbox-top-row">
      <ToolbarChrome bareChromeScope="header-island">
        <ToolbarPill testID="attachment-lightbox-close-pill">
          <LightboxCloseButton label={label} onClose={onClose} />
        </ToolbarPill>
      </ToolbarChrome>
    </View>
  );
}

const LIGHTBOX_FIT = { padding: SPACING[4], maxWidth: 960, maxHeight: 640 };

function LightboxCloseButton({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <ToolbarButton size="large" label={label} onPress={onClose} testID="attachment-lightbox-close">
      <Icon name="close" bareTone="onDarkBackdrop" />
    </ToolbarButton>
  );
}

export function AttachmentLightbox({ source, onClose, gallery }: AttachmentLightboxProps) {
  const { t } = useTranslation();
  const uploaded = useDaemonUploadedImage({
    image: source?.type === "upload" ? source.image : null,
    client: source?.type === "upload" ? source.client : null,
    serverId: source?.type === "upload" ? source.serverId : undefined,
  });
  const metadata = source?.type === "attachment" ? source.metadata : uploaded;
  const attachmentPreview = useAttachmentPreviewUrl(metadata);
  const image: AttachmentPreviewUrl =
    source?.type === "uri" ? { status: "ready", url: source.uri } : attachmentPreview;
  const url = image.status === "ready" ? image.url : null;
  const contentSize = source?.type === "uri" ? source.contentSize : undefined;
  const [errored, setErrored] = useState(false);
  const failed = errored || image.status === "failed";
  const panelActive = useRetainedPanelActive();
  const open = source !== null && panelActive;
  const modalLayer = useGlobalOverlayLayer("modal", open);

  useEffect(() => {
    setErrored(false);
  }, [metadata?.id, url]);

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
              <LightboxImageArea closeLabel={t("message.attachments.closeImage")} onClose={onClose}>
                {failed ? (
                  <Text style={styles.errorText}>{t("message.attachments.imageLoadFailed")}</Text>
                ) : null}
                {!failed && url ? (
                  <ZoomableImage
                    key={index}
                    accessibilityLabel={t("composer.attachments.openImage")}
                    contentSize={contentSize}
                    fit={LIGHTBOX_FIT}
                    onError={handleImageError}
                    onPressOutsideContent={onClose}
                    onFitSwipe={count > 1 ? step : undefined}
                    style={styles.imageViewport}
                    testID="attachment-lightbox"
                    uri={url}
                  />
                ) : null}
                {count > 1 ? (
                  <View pointerEvents="box-none" style={styles.galleryControls}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("message.attachments.previousImage")}
                      accessibilityState={{ disabled: index === 0 }}
                      disabled={index === 0}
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
                      disabled={index === count - 1}
                      onPress={() => step(1)}
                      style={[styles.galleryButton, index === count - 1 && styles.unavailableButton]}
                      testID="attachment-lightbox-next"
                    >
                      <ChevronRight color="white" size={24} />
                    </Pressable>
                  </View>
                ) : null}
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
  children,
}: {
  closeLabel: string;
  onClose: () => void;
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
      <LightboxTopRow label={closeLabel} onClose={onClose} />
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
    paddingHorizontal: FLOATING_RAIL,
    paddingTop: theme.spacing[2],
    flexShrink: 0,
  },
  imageArea: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  imageViewport: {
    flex: 1,
    width: "100%",
    alignSelf: "center",
  },
  galleryControls: {
    position: "absolute",
    bottom: 68,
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
