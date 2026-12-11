import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { Image } from "expo-image";
import ImageIcon from "lucide-react-native/icons/image";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import {
  imageAcquisitionForSource,
  loadLightboxThumbnail,
} from "@/components/use-lightbox-preview";
import { resolveMarkdownPreviewImageSource } from "@/components/markdown/image-source";
import { resolveAssistantImageSource } from "@/utils/assistant-image-source";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { TimelineSyncCursor } from "@/timeline/timeline-sync-plan";
import { loadChatImageHistory, type ChatImageEntry } from "./history";
import type { OpenChatImage } from "./context";
import { useObservedImageAcquisitions } from "@/assistant-image/use-file-versions";
import { galleryNeighbors } from "./cache-policy";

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
let backgroundTail: Promise<void> = Promise.resolve();

function imageKey(image: Pick<OpenChatImage, "cursor" | "identity">) {
  return `${image.cursor.seq}\u0000${image.identity}`;
}

function entryPreview(
  entry: ChatImageEntry,
  client: DaemonClient | null,
  serverId: string,
  workspaceRoot: string,
): ImageLightboxSource {
  if (entry.source.type === "upload") {
    return { type: "upload", image: entry.source.image, client, serverId };
  }
  const source = resolveMarkdownPreviewImageSource({
    source: entry.source.source,
    markdownPath: "",
    workspaceRoot,
  });
  const resolution =
    source === null ? null : resolveAssistantImageSource({ source, workspaceRoot });
  if (resolution?.kind === "direct") return { type: "uri", uri: resolution.uri };
  if (!client || resolution?.kind !== "file_rpc") return { type: "unavailable" };
  return {
    type: "file",
    client,
    serverId,
    resolution,
    occurrence: `${entry.cursor.epoch}:${entry.cursor.seq}`,
  };
}

export function ChatImageGallery({
  client,
  agentId,
  serverId,
  workspaceRoot,
  opened,
  onClose,
  onJump,
}: ChatImageGalleryProps) {
  const { t } = useTranslation();
  const initialKey = imageKey(opened);
  const [entries, setEntries] = useState<readonly ChatImageEntry[]>([]);
  const [selectedKey, setSelectedKey] = useState(initialKey);
  const [loading, setLoading] = useState(client !== null);
  const [failed, setFailed] = useState(false);
  const [paintedKey, setPaintedKey] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [paintedGeneration, setPaintedGeneration] = useState(0);
  const [thumbnails, setThumbnails] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!client || !started) return;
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
      .catch(() => {
        if (current) setFailed(true);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [agentId, client, opened.cursor.epoch, started, workspaceRoot]);

  const items = useMemo(() => {
    const images: GalleryImage[] = entries.map((entry) => ({
      ...entry,
      key: imageKey(entry),
      preview: entryPreview(entry, client, serverId, workspaceRoot),
    }));
    const current = images.findIndex((entry) => entry.key === initialKey);
    if (current >= 0) {
      // Keep the already displayed attachment instead of reading its remote file a second time.
      images[current] = { ...opened, key: initialKey };
      return images;
    }
    // An optimistic, streamed, or locally stored image can precede its server index entry.
    const insertion = images.findIndex((entry) => entry.cursor.seq > opened.cursor.seq);
    images.splice(insertion < 0 ? images.length : insertion, 0, { ...opened, key: initialKey });
    return images;
  }, [client, entries, initialKey, opened, serverId, workspaceRoot]);
  const index = Math.max(
    0,
    items.findIndex((entry) => entry.key === selectedKey),
  );
  const selected = items[index]!;
  const nearby =
    paintedKey === selected.key ? [index, ...galleryNeighbors(index, items.length)] : [];
  const candidates = nearby.map((position) => imageAcquisitionForSource(items[position]!.preview));
  const observed = useObservedImageAcquisitions(candidates);
  const revisions = JSON.stringify(observed.map((item) => item?.key));
  const observing = candidates.some((item, position) => item?.observation && !observed[position]);
  const onImageLoad = useStableEvent(() => {
    setPaintedKey(selected.key);
    setStarted(true);
    setPaintedGeneration((generation) => generation + 1);
  });
  useEffect(() => {
    if (paintedKey !== selected.key || observing) return;
    let current = true;
    // Selection changes invalidate queued work. Only one background read runs across generations;
    // a foreground selection can acquire immediately while that one read finishes.
    const task = backgroundTail.then(async () => {
      for (const position of [index, ...galleryNeighbors(index, items.length)]) {
        if (!current) return undefined;
        const item = items[position]!;
        try {
          const url = await loadLightboxThumbnail(item.preview);
          if (url && current)
            setThumbnails((previous) => {
              const next = new Map(previous);
              next.delete(item.key);
              next.set(item.key, url);
              if (next.size > 64) next.delete(next.keys().next().value!);
              return next;
            });
        } catch {
          // A missing neighbor keeps its placeholder and remains independently selectable.
          if (current)
            setThumbnails((previous) => {
              const next = new Map(previous);
              next.delete(item.key);
              return next;
            });
        }
      }
      return undefined;
    });
    backgroundTail = task.catch(() => undefined);
    return () => {
      current = false;
    };
  }, [index, items, observing, paintedGeneration, paintedKey, revisions, selected.key]);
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
    strip.current?.scrollToOffset({
      offset: Math.max(0, THUMB_STEP * index - (width - THUMB_STEP) / 2),
      animated: false,
    });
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
      onImageLoad={onImageLoad}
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
            extraData={thumbnails}
            keyExtractor={(entry) => entry.key}
            initialNumToRender={8}
            maxToRenderPerBatch={6}
            windowSize={3}
            showsHorizontalScrollIndicator
            onLayout={(event) => {
              layoutWidth.current = event.nativeEvent.layout.width;
              center();
            }}
            getItemLayout={(_, position) => ({
              length: THUMB_STEP,
              offset: THUMB_STEP * position,
              index: position,
            })}
            renderItem={({ item, index: position }) => (
              <Thumbnail
                image={item}
                url={thumbnails.get(item.key)}
                index={position}
                selected={item.key === selectedKey}
                onPress={() => select(position)}
              />
            )}
          />
        </View>
      }
    />
  );
}

function Thumbnail({
  image,
  url,
  index,
  selected,
  onPress,
}: {
  image: GalleryImage;
  url: string | undefined;
  index: number;
  selected: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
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
        {url ? (
          <Image source={url} recyclingKey={image.key} contentFit="cover" style={styles.image} />
        ) : (
          <ImageIcon color="#ddd" size={18} />
        )}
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
    width: 52,
    height: 52,
    borderWidth: 2,
    borderColor: "transparent",
    borderRadius: 7,
    backgroundColor: "#333",
    overflow: "hidden",
    justifyContent: "center",
    alignItems: "center",
  },
  selected: { borderColor: "white" },
  image: { width: "100%", height: "100%" },
}));
