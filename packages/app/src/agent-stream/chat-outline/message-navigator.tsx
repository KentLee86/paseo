import List from "lucide-react-native/icons/list";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  FlatList,
  View,
  useWindowDimensions,
  type AccessibilityActionEvent,
  type ListRenderItem,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { CenteredDialog } from "@/components/ui/centered-dialog";
import { SearchField } from "@/components/ui/search-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useStableEvent } from "@/hooks/use-stable-event";
import {
  buildOutlineRows,
  captureOutlineAnchor,
  filterOutlinePrompts,
  formatOutlineTimestamp,
  getOutlineNeighborhood,
  layoutOutlineRows,
  restoreOutlineAnchor,
  scrubOutlineIndex,
  type OutlineListAnchor,
  type OutlineRow,
} from "./message-list";
import type { ChatOutlinePrompt } from "./model";

import type { ChatOutline } from "./use-chat-outline";
const activation = [{ name: "activate" }] as const;
const outlineRowKey = (row: OutlineRow) => row.key;
const OUTLINE_HEIGHT_FRACTION = 0.7;
const SCRUB_PREVIEW_ROW_HEIGHT = 42;
const SCRUB_PREVIEW_CHROME_HEIGHT = 38;
const SCRUB_PREVIEW_BUTTON_CLEARANCE = 64;

function OutlineRowView({
  row,
  height,
  selected,
  onSelect,
}: {
  row: OutlineRow;
  height: number;
  selected: boolean;
  onSelect: (seq: number) => void;
}) {
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const onPress = useCallback(() => {
    if (row.kind === "prompt") onSelect(row.prompt.seq);
  }, [row, onSelect]);
  if (row.kind === "day") {
    return (
      <View style={[styles.day, styles.dayHeader, { height }]}>
        <Text accessibilityRole="header" style={[styles.timestamp, styles.dateText]}>
          {row.date}
        </Text>
      </View>
    );
  }
  const { seq, preview } = row.prompt;
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      onPress={onPress}
      style={[styles.prompt, selected && styles.selectedPrompt, { height }]}
      testID={`desktop-chat-outline-prompt-${seq}`}
    >
      <Text numberOfLines={1} style={styles.preview}>
        {preview || row.timestamp}
      </Text>
      {preview ? <Text style={styles.timestamp}>{row.timestamp}</Text> : null}
    </PressHighlight>
  );
}

function OutlineDialogHeader({ title, onClose }: { title: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.header}>
      <Text accessibilityRole="header" style={styles.heading}>
        {title}
      </Text>
      <Button
        accessibilityLabel={t("common.actions.close")}
        leftIcon={X}
        onPress={onClose}
        variant="ghost"
      />
    </View>
  );
}

function ScrubNeighborhood({
  prompts,
  index,
  radius,
  width,
  rowHeight,
}: {
  prompts: readonly ChatOutlinePrompt[];
  index: number;
  radius: number;
  width: number;
  rowHeight: number;
}) {
  const activeDate = formatOutlineTimestamp(prompts[index].timestamp).date;
  return (
    <View
      pointerEvents="none"
      style={[styles.scrubPreview, { width }]}
      testID="desktop-chat-outline-neighborhood"
    >
      <View style={styles.scrubHeader}>
        <Text style={styles.scrubCount} testID="desktop-chat-outline-position">
          {`${index + 1} / ${prompts.length}`}
        </Text>
        {activeDate ? <Text style={styles.scrubCount}>{activeDate}</Text> : null}
      </View>
      {getOutlineNeighborhood(prompts, index, radius).map(({ prompt, position, current }) => {
        const { date, timestamp } = formatOutlineTimestamp(prompt.timestamp);
        const rowDate = date.slice(0, 4) === activeDate.slice(0, 4) ? date.slice(5) : date;
        const rowTime = date ? timestamp.slice(date.length + 1, date.length + 6) : "";
        return (
          <View
            key={prompt.seq}
            testID={
              current
                ? "desktop-chat-outline-current"
                : `desktop-chat-outline-neighbor-${prompt.seq}`
            }
            style={[styles.scrubRow, { height: rowHeight }, current && styles.scrubCurrent]}
          >
            <Text style={[styles.scrubNumber, current && styles.scrubCurrentText]}>{position}</Text>
            <Text
              numberOfLines={2}
              ellipsizeMode="tail"
              style={[styles.scrubText, current && styles.scrubCurrentText]}
            >
              {prompt.preview || timestamp}
            </Text>
            {rowDate ? (
              <View style={styles.scrubMetadata}>
                <Text numberOfLines={1} style={styles.scrubDate}>
                  {rowDate}
                </Text>
                <Text numberOfLines={1} style={styles.scrubDate}>
                  {rowTime}
                </Text>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

export function MessageNavigator({
  outline,
  bottom,
  width,
  height,
}: {
  outline: ChatOutline;
  bottom: number;
  width: number;
  height: number;
}) {
  const { prompts, activePrompt, jumpToPrompt: onJumpToPrompt } = outline;
  const { t } = useTranslation();
  const title = t("settings.appearance.chatOutline.title");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const listRef = useRef<FlatList<OutlineRow>>(null);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [scrub, setScrub] = useState<{ prompts: ChatOutlinePrompt[]; index: number } | null>(null);
  const [scrubPeeking, setScrubPeeking] = useState(false);
  const activeSeq = useSyncExternalStore(activePrompt.subscribe, activePrompt.getActiveSeq);
  const [jumpPosition, setJumpPosition] = useState<{
    seq: number;
    readingSeq: number | null;
  } | null>(null);
  useEffect(() => setJumpPosition(null), [activePrompt]);
  // Close to the end, the transcript can't always bring the requested message to the
  // reading anchor. Show the user's chosen position until the viewport reports a new one.
  const currentSeq = jumpPosition?.readingSeq === activeSeq ? jumpPosition.seq : activeSeq;
  const currentIndex = useMemo(() => {
    const index = prompts.findIndex((prompt) => prompt.seq === currentSeq);
    return index < 0 ? prompts.length - 1 : index;
  }, [currentSeq, prompts]);
  useEffect(() => {
    if (scrub || !jumpPosition || jumpPosition.readingSeq === activeSeq) return;
    setJumpPosition(null);
  }, [activeSeq, jumpPosition, scrub]);
  const scrubSession = useRef<{
    prompts: ChatOutlinePrompt[];
    start: number;
    current: number;
    before: number | null;
  } | null>(null);
  const [initialScroll, setInitialScroll] = useState({ index: 0, offset: 0 });
  const restored = useRef(false);
  const anchorRef = useRef<OutlineListAnchor | null>(null);
  const { fontScale } = useWindowDimensions();
  const filter = query.trim();
  const filteredRows = useMemo(
    () => buildOutlineRows(filterOutlinePrompts(prompts, filter)),
    [filter, prompts],
  );
  const layouts = useMemo(
    () => layoutOutlineRows(filteredRows, fontScale),
    [filteredRows, fontScale],
  );
  const close = useCallback(() => {
    setQuery("");
    setOpen(false);
  }, []);
  useEffect(() => {
    if (filter) listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [filter]);

  const updateQuery = useCallback(
    (text: string) => {
      if (!filter && text.trim()) {
        restored.current = false;
        setInitialScroll(restoreOutlineAnchor(filteredRows, layouts, anchorRef.current));
      }
      setQuery(text);
    },
    [filter, filteredRows, layouts],
  );
  const openList = useCallback(() => {
    restored.current = false;
    setSelectedSeq((previous) => previous ?? currentSeq);
    setInitialScroll(restoreOutlineAnchor(filteredRows, layouts, anchorRef.current));
    setOpen(true);
  }, [currentSeq, filteredRows, layouts]);
  const expandedState = useMemo(() => ({ expanded: open }), [open]);
  // RN Web skips its initial scroll when given a native contentOffset.
  // Apply the pixel offset once the virtual list has measured its content.

  const restorePosition = useStableEvent(() => {
    if (restored.current || filter || initialScroll.offset <= 0) return;
    restored.current = true;
    listRef.current?.scrollToOffset({ offset: initialScroll.offset, animated: false });
  });
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open, close]);
  const getItemLayout = useCallback(
    (_: ArrayLike<OutlineRow> | null | undefined, index: number) => layouts[index],
    [layouts],
  );
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (filter) return;
      const anchor = captureOutlineAnchor(filteredRows, layouts, event.nativeEvent.contentOffset.y);
      if (anchor) anchorRef.current = anchor;
    },
    [filter, filteredRows, layouts],
  );
  const onSelect = useCallback(
    (seq: number) => {
      setSelectedSeq(seq);
      setJumpPosition({ seq, readingSeq: activePrompt.getActiveSeq() });
      if (filter) anchorRef.current = { key: String(seq), within: 0 };
      close();
      onJumpToPrompt(seq);
    },
    [activePrompt, close, filter, onJumpToPrompt],
  );
  const renderRow = useCallback<ListRenderItem<OutlineRow>>(
    ({ item, index }) => (
      <OutlineRowView
        row={item}
        height={layouts[index].length}
        selected={item.kind === "prompt" && selectedSeq === item.prompt.seq}
        onSelect={onSelect}
      />
    ),
    [selectedSeq, layouts, onSelect],
  );
  const moveScrub = useStableEvent((distance: number) => {
    const session = scrubSession.current;
    if (!session) return;
    const index = scrubOutlineIndex(session.start, distance, session.prompts.length);
    const prompt = session.prompts[index];
    if (!prompt || index === session.current) return;
    session.current = index;
    setScrub({ prompts: session.prompts, index });
    onJumpToPrompt(prompt.seq);
  });
  const startScrub = useStableEvent((distance: number) => {
    const index = currentIndex;
    const prompt = prompts[index];
    if (!prompt) return;
    scrubSession.current = { prompts, start: index, current: index, before: selectedSeq };
    setScrub({ prompts, index });
    moveScrub(distance);
  });
  const finishScrub = useStableEvent((commit: boolean) => {
    setScrubPeeking(false);
    const session = scrubSession.current;
    if (!session) return;
    scrubSession.current = null;
    setScrub(null);
    if (!commit) {
      if (session.current !== session.start) {
        const seq = session.prompts[session.start].seq;
        setJumpPosition({ seq, readingSeq: activePrompt.getActiveSeq() });
        onJumpToPrompt(seq);
      }
      setSelectedSeq(session.before);
      return;
    }
    if (session.current !== session.start) {
      const seq = session.prompts[session.current].seq;
      anchorRef.current = { key: String(seq), within: 0 };
      setJumpPosition({ seq, readingSeq: activePrompt.getActiveSeq() });
      setSelectedSeq(seq);
    }
  });
  // Web pan translation restarts at activation. Count from the original press instead.
  const pressY = useRef(0);
  const showScrubPeek = useCallback(() => setScrubPeeking(true), []);
  const tapList = useStableEvent(openList);
  const scrubGesture = useMemo(() => {
    const pan = Gesture.Pan()
      .maxPointers(1)
      .activeOffsetY([-10, 10])
      .failOffsetX([-18, 18])
      .runOnJS(true)
      .onBegin(({ absoluteY }) => {
        pressY.current = absoluteY;
        showScrubPeek();
      })
      .onStart(({ absoluteY }) => startScrub(absoluteY - pressY.current))
      .onUpdate(({ absoluteY }) => moveScrub(absoluteY - pressY.current))
      .onFinalize((_, success) => finishScrub(success));
    const tap = Gesture.Tap()
      .maxDuration(300)
      .maxDistance(10)
      .runOnJS(true)
      .onEnd((_, success) => {
        if (success) tapList();
      });
    return Gesture.Exclusive(pan, tap);
  }, [finishScrub, moveScrub, showScrubPeek, startScrub, tapList]);
  const activate = useStableEvent((event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === "activate") tapList();
  });

  const listStyle = useMemo(() => {
    const lastRow = layouts.at(-1);
    const contentHeight = lastRow ? lastRow.offset + lastRow.length : 88;
    return {
      height: Math.min(contentHeight, height * OUTLINE_HEIGHT_FRACTION),
      flexGrow: 0,
      flexShrink: 1,
    };
  }, [height, layouts]);
  const empty = useMemo(
    () => (filter ? <Text style={styles.empty}>{t("common.empty.noResults")}</Text> : undefined),
    [filter, t],
  );

  const previewSpace = height - bottom - SCRUB_PREVIEW_BUTTON_CLEARANCE;
  const previewRowHeight = Math.ceil(SCRUB_PREVIEW_ROW_HEIGHT * Math.max(1, fontScale));
  const maxPreviewRows = Math.floor(
    (previewSpace - SCRUB_PREVIEW_CHROME_HEIGHT * Math.max(1, fontScale)) / previewRowHeight,
  );
  const previewRadius = Math.min(2, Math.floor((maxPreviewRows - 1) / 2));
  if (!prompts.length) return null;
  const list = open ? (
    <CenteredDialog onClose={close} maxHeight="70%" testID="desktop-message-outline-dialog">
      <OutlineDialogHeader title={title} onClose={close} />

      <View style={styles.search}>
        <SearchField
          value={query}
          onChangeText={updateQuery}
          placeholder={t("common.placeholders.search")}
          clearAccessibilityLabel={t("providerCatalog.clearSearch")}
          fullWidth
          testID="desktop-message-outline-search-field"
        />
      </View>
      <FlatList
        key={filter ? "filtered" : "unfiltered"}
        ref={listRef}
        data={filteredRows}
        keyExtractor={outlineRowKey}
        getItemLayout={getItemLayout}
        initialScrollIndex={filter ? undefined : initialScroll.index || undefined}
        onContentSizeChange={restorePosition}
        onScroll={onScroll}
        scrollEventThrottle={32}
        keyboardShouldPersistTaps="handled"
        renderItem={renderRow}
        ListEmptyComponent={empty}
        style={listStyle}
      />
    </CenteredDialog>
  ) : null;

  return (
    <>
      <View pointerEvents="box-none" style={[styles.bottomControls, { bottom }]}>
        <GestureDetector gesture={scrubGesture}>
          <View
            collapsable={false}
            accessible
            accessibilityRole="button"
            accessibilityLabel={title}
            accessibilityState={expandedState}
            accessibilityActions={activation}
            onAccessibilityAction={activate}
            style={open || scrubPeeking ? undefined : styles.idleControl}
            testID="desktop-chat-outline-scrub"
          >
            <View pointerEvents="none" style={styles.floatingButton}>
              <List size={21} color={styles.heading.color} />
            </View>
          </View>
        </GestureDetector>
        {!scrubPeeking || open || prompts.length < 2 || previewRadius < 0 ? null : (
          <ScrubNeighborhood
            prompts={scrub?.prompts ?? prompts}
            index={scrub?.index ?? currentIndex}
            radius={previewRadius}
            width={Math.max(1, Math.min(320, width - 24))}
            rowHeight={previewRowHeight}
          />
        )}
      </View>
      {list}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  bottomControls: {
    position: "absolute",
    right: theme.spacing[3],
    alignItems: "flex-end",
  },
  idleControl: { opacity: 0.72 },
  floatingButton: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
    width: 46,
    height: 46,
    borderRadius: 23,
    ...theme.shadow.sm,
  },
  scrubPreview: {
    position: "absolute",
    bottom: "100%",
    right: 0,
    marginBottom: theme.spacing[2],
    padding: theme.spacing[1],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
    ...theme.shadow.sm,
  },
  scrubHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    gap: theme.spacing[2],
  },
  scrubCount: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  scrubRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 3,
    borderRadius: theme.borderRadius.sm,
  },
  scrubCurrent: {
    backgroundColor: theme.colors.surface2,
  },
  scrubNumber: {
    minWidth: 20,
    color: theme.colors.foregroundMuted,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    textAlign: "right",
  },
  scrubText: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: 12,
    lineHeight: 16,
  },
  scrubMetadata: {
    flexShrink: 0,
    alignItems: "flex-end",
  },
  scrubDate: {
    color: theme.colors.foregroundMuted,
    fontSize: 10,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
  },
  scrubCurrentText: {
    color: theme.colors.foreground,
    fontWeight: "700",
  },

  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  search: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  empty: {
    padding: theme.spacing[4],
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
  heading: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: "600",
  },
  prompt: {
    paddingHorizontal: theme.spacing[4],
    justifyContent: "center",
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  selectedPrompt: {
    backgroundColor: theme.colors.surface2,
    borderColor: theme.colors.accent,
    borderWidth: 1,
  },
  day: {
    paddingHorizontal: theme.spacing[4],
    justifyContent: "center",
    backgroundColor: theme.colors.surface1,
  },
  dayHeader: {
    backgroundColor: theme.colors.surface2,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  dateText: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
  },
  preview: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  timestamp: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
