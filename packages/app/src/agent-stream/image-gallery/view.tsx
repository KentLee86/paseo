import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { Image } from "expo-image";
import { Image as ImageIcon } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import { useLightboxPreview } from "@/components/use-lightbox-preview";
import { resolveMarkdownPreviewImageSource } from "@/components/markdown/image-source";
import { resolveAssistantImageSource } from "@/utils/assistant-image-source";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { TimelineSyncCursor } from "@/timeline/timeline-sync-plan";
import { loadChatImageHistory, type ChatImageEntry } from "./history";
import type { OpenChatImage } from "./context";

interface GalleryImage extends OpenChatImage {
  key: string;
}

interface ChatImageGalleryProps {
  client: DaemonClient | null;
  agentId: string;
  serverId: string;
  workspaceRoot: string;
  opened: OpenChatImage;
  onClose: () => void;
  onJump: (cursor: TimelineSyncCursor) => void;
}

const THUMB_STEP = 58;

function imageKey(image: Pick<OpenChatImage, "cursor" | "identity">) {
  return `${image.cursor.seq}\u0000${image.identity}`;
}

function entryPreview(
  entry: ChatImageEntry,
  client: DaemonClient | null,
  serverId: string,
  agentId: string,
  workspaceRoot: string,
): ImageLightboxSource {
  if (entry.source.type === "upload") {
    return { type: "upload", image: entry.source.image, client, serverId };
  }
  const source = resolveMarkdownPreviewImageSource({ source: entry.source.source, markdownPath: "", workspaceRoot });
  const resolution = source === null ? null : resolveAssistantImageSource({ source, workspaceRoot });
  if (resolution?.kind === "direct") return { type: "uri", uri: resolution.uri };
  if (!client || resolution?.kind !== "file_rpc") return { type: "unavailable" };
  return { type: "file", client, serverId, resolution, occurrence: `${agentId}:${entry.cursor.epoch}:${entry.cursor.seq}` };
}

export function ChatImageGallery({ client, agentId, serverId, workspaceRoot, opened, onClose, onJump }: ChatImageGalleryProps) {
  const { t } = useTranslation();
  const initialKey = imageKey(opened);
  const [entries, setEntries] = useState<readonly ChatImageEntry[]>([]);
  const [selectedKey, setSelectedKey] = useState(initialKey);
  const [loading, setLoading] = useState(client !== null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!client) return;
    let current = true;
    setLoading(true);
    setFailed(false);
    void loadChatImageHistory({
      client,
      agentId,
      epoch: opened.cursor.epoch,
      workspaceRoot,
      isCurrent: () => current,
      onEntries: setEntries,
    })
      .catch(() => { if (current) setFailed(true); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [agentId, client, opened.cursor.epoch, workspaceRoot]);

  const items = useMemo(() => {
    const images: GalleryImage[] = entries.map((entry) => ({
      ...entry, key: imageKey(entry), preview: entryPreview(entry, client, serverId, agentId, workspaceRoot),
    }));
    const current = images.findIndex((entry) => entry.key === initialKey);
    if (current >= 0) return images;
    // An optimistic, streamed, or locally stored image can precede its server index entry.
    const insertion = images.findIndex((entry) => entry.cursor.seq > opened.cursor.seq);
    images.splice(insertion < 0 ? images.length : insertion, 0, { ...opened, key: initialKey });
    return images;
  }, [agentId, client, entries, initialKey, opened, serverId, workspaceRoot]);
  const index = Math.max(0, items.findIndex((entry) => entry.key === selectedKey));
  const selected = items[index]!;
  const select = useStableEvent((next: number) => {
    const destination = items[next];
    if (!destination || destination.key === selectedKey) return;
    setSelectedKey(destination.key);
    if (destination.cursor.seq !== selected.cursor.seq) onJump(destination.cursor);
  });
  const strip = useRef<FlatList<GalleryImage>>(null);
  const layoutWidth = useRef(0);
  const center = useStableEvent(() => {
    const width = layoutWidth.current;
    if (width <= 0) return;
    strip.current?.scrollToOffset({ offset: Math.max(0, THUMB_STEP * index - (width - THUMB_STEP) / 2), animated: false });
  });
  useEffect(() => {
    const frame = requestAnimationFrame(center);
    return () => cancelAnimationFrame(frame);
  }, [center, index]);

  return (
    <AttachmentLightbox
      source={selected.preview}
      onClose={onClose}
      selectionKey={selected.key}
      gallery={{ index, count: items.length, select }}
      filmstrip={
        <View style={styles.strip}>
          {loading || failed ? (
            <Text style={styles.status} accessibilityLiveRegion="polite">
              {loading ? t("common.loading") : t("agentStream.historyLoadFailed")}
            </Text>
          ) : null}
          <FlatList
            ref={strip}
            testID="chat-image-filmstrip"
            horizontal
            style={styles.thumbnailList}
            data={items}
            extraData={selectedKey}
            keyExtractor={(entry) => entry.key}
            initialNumToRender={8}
            maxToRenderPerBatch={6}
            windowSize={3}
            showsHorizontalScrollIndicator
            onLayout={(event) => { layoutWidth.current = event.nativeEvent.layout.width; center(); }}
            getItemLayout={(_, position) => ({ length: THUMB_STEP, offset: THUMB_STEP * position, index: position })}
            renderItem={({ item, index: position }) => (
              <Thumbnail image={item} index={position} selected={item.key === selectedKey} onPress={() => select(position)} />
            )}
          />
        </View>
      }
    />
  );
}

function Thumbnail({ image, index, selected, onPress }: { image: GalleryImage; index: number; selected: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  const preview = useLightboxPreview(image.preview);
  return (
    <Pressable
      testID={`chat-image-thumb-${index}`}
      accessibilityRole="button"
      accessibilityLabel={`${index + 1}. ${image.label || t("composer.attachments.openImage")}`}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={styles.thumbSlot}
    >
      <View style={[styles.thumbnail, selected && styles.selected]}>
        {preview.status === "ready" ? (
          <Image
            source={preview.url}
            recyclingKey={image.key}
            contentFit="cover"
            style={styles.image}
          />
        ) : <ImageIcon color="#ddd" size={18} />}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create(() => ({
  strip: {
    flexShrink: 0,
    width: "100%",
    marginBottom: 8,
    backgroundColor: "rgba(0,0,0,0.82)",
    paddingVertical: 6,
  },
  thumbnailList: { height: 52, flexGrow: 0 },
  status: { color: "white", textAlign: "center" },
  thumbSlot: { width: THUMB_STEP, alignItems: "center", justifyContent: "center" },
  thumbnail: {
    width: 52, height: 52, borderWidth: 2, borderColor: "transparent", borderRadius: 7,
    backgroundColor: "#333", overflow: "hidden", justifyContent: "center", alignItems: "center",
  },
  selected: { borderColor: "white" },
  image: { width: "100%", height: "100%" },
}));
