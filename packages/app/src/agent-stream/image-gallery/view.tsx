import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Pressable, Text, View } from "react-native";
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

import { advance, initialRange } from "./batch";

type GalleryImage = (OpenChatImage | ChatImageEntry) & { key: string };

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
    occurrence: `${agentId}:${entry.cursor.epoch}:${entry.cursor.seq}`,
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
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!client) {
      setLoading(false);
      return;
    }
    let current = true;
    setLoading(true);
    setFailed(false);
    void loadChatImageHistory({
      client,
      agentId,
      epoch: opened.cursor.epoch,
      focusSeq: opened.cursor.seq,
      workspaceRoot,
      isCurrent: () => current,
      onEntries: (rows) => {
        if (current)
          setEntries((previous) => (retry && previous.length > rows.length ? previous : rows));
      },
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
  }, [agentId, client, opened.cursor.epoch, opened.cursor.seq, workspaceRoot, retry]);

  const items = useMemo(() => {
    const images: GalleryImage[] = entries.map((entry) => ({
      ...entry,
      key: imageKey(entry),
    }));
    const current = images.findIndex((entry) => entry.key === initialKey);
    if (current >= 0) {
      images[current] = { ...opened, key: initialKey };
      return images;
    }
    // An optimistic, streamed, or locally stored image can precede its server index entry.
    const insertion = images.findIndex((entry) => entry.cursor.seq > opened.cursor.seq);
    images.splice(insertion < 0 ? images.length : insertion, 0, { ...opened, key: initialKey });
    return images;
  }, [entries, initialKey, opened]);
  const index = Math.max(
    0,
    items.findIndex((entry) => entry.key === selectedKey),
  );
  const selected = items[index]!;
  const count = items.length;
  const [batch, setBatch] = useState(() => ({ count, range: initialRange(index, count) }));
  const range = batch.count === count ? batch.range : initialRange(index, count);
  const drag = useRef<number | null>(null);
  useEffect(() => {
    drag.current = null;
    setBatch({ count, range: initialRange(index, count) });
  }, [items]);
  const previewFor = (item: GalleryImage) =>
    "preview" in item ? item.preview : entryPreview(item, client, serverId, agentId, workspaceRoot);
  const move = useStableEvent((from: number, to: number) => {
    setBatch((prior) => {
      if (prior.count !== count) return { count, range: initialRange(to, count) };
      const next = advance(prior.range, from, to, count);
      return next === prior.range ? prior : { count, range: next };
    });
  });
  const select = useStableEvent((next: number) => {
    const destination = items[next];
    if (!destination || destination.key === selectedKey) return;
    drag.current = null;
    move(index, next);
    setSelectedKey(destination.key);
    if (destination.cursor.seq !== selected.cursor.seq) onJump(destination.cursor);
  });
  const strip = useRef<ScrollView>(null);
  const layoutWidth = useRef(0);
  const center = useStableEvent(() => {
    const width = layoutWidth.current;
    if (width <= 0) return;
    strip.current?.scrollTo({
      x: Math.max(0, THUMB_STEP * index - (width - THUMB_STEP) / 2),
      animated: false,
    });
  });
  useEffect(() => {
    const frame = requestAnimationFrame(center);
    return () => cancelAnimationFrame(frame);
  }, [center, index]);

  return (
    <AttachmentLightbox
      source={previewFor(selected)}
      onClose={onClose}
      selectionKey={selected.key}
      gallery={{ index, count: items.length, select }}
      filmstrip={
        <View style={styles.strip}>
          {failed ? (
            <Pressable
              accessibilityRole="button"
              testID="chat-image-retry"
              onPress={() => setRetry((value) => value + 1)}
            >
              <Text style={styles.status} accessibilityLiveRegion="polite">
                {t("agentStream.historyLoadFailed")} {t("common.actions.retry")}
              </Text>
            </Pressable>
          ) : loading && count === 1 ? (
            <Text style={styles.status} accessibilityLiveRegion="polite">
              {t("common.loading")}
            </Text>
          ) : null}
          <ScrollView
            ref={strip}
            onContentSizeChange={center}
            key={count}
            testID="chat-image-filmstrip"
            horizontal
            style={styles.thumbnailList}
            onScrollBeginDrag={(event) => {
              drag.current = event.nativeEvent.contentOffset.x;
            }}
            scrollEventThrottle={32}
            onScroll={(event) => {
              const previous = drag.current;
              if (previous === null) return;
              const offset = event.nativeEvent.contentOffset.x;
              const width = event.nativeEvent.layoutMeasurement.width;
              const middle = (x: number) =>
                Math.min(count - 1, Math.max(0, Math.floor((x + width / 2) / THUMB_STEP)));
              if (middle(previous) === middle(offset)) return;
              drag.current = offset;
              move(middle(previous), middle(offset));
            }}
            showsHorizontalScrollIndicator
            onLayout={(event) => {
              layoutWidth.current = event.nativeEvent.layout.width;
              center();
            }}
          >
            <View style={{ width: THUMB_STEP * range.start }} />
            {items.slice(range.start, range.end).map((item, offset) => {
              const position = range.start + offset;
              return (
                <Thumbnail
                  key={item.key}
                  image={item}
                  source={previewFor(item)}
                  index={position}
                  selected={item.key === selectedKey}
                  onPress={() => select(position)}
                />
              );
            })}
            <View style={{ width: THUMB_STEP * (count - range.end) }} />
          </ScrollView>
        </View>
      }
    />
  );
}

function Thumbnail({
  image,
  source,
  index,
  selected,
  onPress,
}: {
  image: GalleryImage;
  source: ImageLightboxSource;
  index: number;
  selected: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const preview = useLightboxPreview(source, { variant: "filmstrip" });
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
