import * as Haptics from "expo-haptics";
import List from "lucide-react-native/icons/list";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  FlatList,
  Keyboard,
  Modal,
  Platform,
  View,
  useWindowDimensions,
  type ListRenderItem,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { SafeAreaView } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { CenteredDialog } from "@/components/ui/centered-dialog";
import { SearchField } from "@/components/ui/search-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import { supportsTouchHaptics } from "@/constants/touch-timing";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useOptionalPaneContext } from "@/panels/pane-context";
import { WindowSafeArea } from "@/window-layout";
import { useStreamTopOverlayInset } from "../top-overlay";
import { NATIVE_CHAT_OUTLINE_BUTTON_GAP, NATIVE_CHAT_OUTLINE_BUTTON_HEIGHT } from "./geometry";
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
} from "./mobile-outline-model";
import type { ActivePromptSource, ChatOutlinePrompt } from "./model";
import { MobileQuickActions } from "./mobile-quick-actions";

export interface ChatOutlineRailProps {
  prompts: ChatOutlinePrompt[];
  activePrompt: ActivePromptSource;
  onJumpToPrompt: (seq: number) => void;
  bottomOffset?: number;
  agentId?: string;
}

const outlineRowKey = (row: OutlineRow) => row.key;
const ANDROID_OUTLINE_HEIGHT_FRACTION = 0.7;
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
      <View style={[styles.day, Platform.OS === "android" && styles.androidDay, { height }]}>
        <Text
          accessibilityRole="header"
          style={[styles.timestamp, Platform.OS === "android" && styles.androidDate]}
        >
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
      testID={`mobile-chat-outline-prompt-${seq}`}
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
      testID="mobile-chat-outline-neighborhood"
    >
      <View style={styles.scrubHeader}>
        <Text style={styles.scrubCount} testID="mobile-chat-outline-position">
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
              current ? "mobile-chat-outline-current" : `mobile-chat-outline-neighbor-${prompt.seq}`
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

export function ChatOutlineRail({
  prompts,
  activePrompt,
  onJumpToPrompt,
  bottomOffset,
  agentId,
}: ChatOutlineRailProps) {
  const { t } = useTranslation();
  const topInset = useStreamTopOverlayInset();
  const title = t("settings.appearance.chatOutline.title");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const listRef = useRef<FlatList<OutlineRow>>(null);
  const pane = useOptionalPaneContext();
  const copyCurrentAgentId = useStableEvent(() => {
    if (agentId) void pane?.commands.copyAgentId?.(agentId);
  });
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [scrub, setScrub] = useState<{ prompts: ChatOutlinePrompt[]; index: number } | null>(null);
  const [scrubPeeking, setScrubPeeking] = useState(false);
  const activeSeq = useSyncExternalStore(activePrompt.subscribe, activePrompt.getActiveSeq);
  const [jumpPosition, setJumpPosition] = useState<{
    seq: number;
    readingSeq: number | null;
  } | null>(null);
  useEffect(() => setJumpPosition(null), [activePrompt, agentId]);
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
  const anchorRef = useRef<OutlineListAnchor | null>(null);
  const { fontScale, height, width } = useWindowDimensions();
  const android = Platform.OS === "android";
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
    if (android) Keyboard.dismiss();
    setQuery("");
    setOpen(false);
  }, [android]);
  useEffect(() => {
    if (filter) listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [filter]);

  const updateQuery = useCallback(
    (text: string) => {
      if (!filter && text.trim()) {
        setInitialScroll(restoreOutlineAnchor(filteredRows, layouts, anchorRef.current));
      }
      setQuery(text);
    },
    [filter, filteredRows, layouts],
  );
  const openList = useCallback(() => {
    setSelectedSeq((previous) => previous ?? currentSeq);
    setInitialScroll(restoreOutlineAnchor(filteredRows, layouts, anchorRef.current));
    setOpen(true);
  }, [currentSeq, filteredRows, layouts]);
  const expandedState = useMemo(() => ({ expanded: open }), [open]);
  const contentOffset = useMemo(
    () => (initialScroll.offset > 0 ? { x: 0, y: initialScroll.offset } : undefined),
    [initialScroll.offset],
  );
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
    if (supportsTouchHaptics) void Haptics.selectionAsync().catch(() => {});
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
  const showScrubPeek = useCallback(() => setScrubPeeking(true), []);
  const scrubGesture = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .activeOffsetY([-10, 10])
        .failOffsetX([-18, 18])
        .runOnJS(true)
        .onBegin(showScrubPeek)
        .onStart(({ translationY }) => startScrub(translationY))
        .onUpdate(({ translationY }) => moveScrub(translationY))
        .onFinalize((_, success) => finishScrub(success)),
    [finishScrub, moveScrub, showScrubPeek, startScrub],
  );

  const listStyle = useMemo(() => {
    if (!android) return undefined;
    const lastRow = layouts.at(-1);
    const contentHeight = lastRow ? lastRow.offset + lastRow.length : 88;
    return {
      height: Math.min(contentHeight, height * ANDROID_OUTLINE_HEIGHT_FRACTION),
      flexGrow: 0,
      flexShrink: 1,
    };
  }, [android, height, layouts]);
  const empty = useMemo(
    () => (filter ? <Text style={styles.empty}>{t("common.empty.noResults")}</Text> : undefined),
    [filter, t],
  );

  const showBottomOutline = android && bottomOffset !== undefined;
  const quickActions =
    showBottomOutline &&
    agentId &&
    pane?.host === "main" &&
    pane.commands.openNewAgent &&
    pane.commands.copyAgentId ? (
      <MobileQuickActions
        bottom={bottomOffset}
        onOpenNewAgent={pane.commands.openNewAgent}
        onCopyAgentId={copyCurrentAgentId}
      />
    ) : null;
  if (prompts.length === 0) return quickActions;
  const previewSpace = height - (bottomOffset ?? 0) - topInset - SCRUB_PREVIEW_BUTTON_CLEARANCE;
  const previewRowHeight = Math.ceil(SCRUB_PREVIEW_ROW_HEIGHT * Math.max(1, fontScale));
  const maxPreviewRows = Math.floor(
    (previewSpace - SCRUB_PREVIEW_CHROME_HEIGHT * Math.max(1, fontScale)) / previewRowHeight,
  );
  const previewRadius = Math.min(2, Math.floor((maxPreviewRows - 1) / 2));
  const list = open ? (
    <>
      <OutlineDialogHeader title={title} onClose={close} />
      {android ? (
        <View style={styles.search}>
          <SearchField
            value={query}
            onChangeText={updateQuery}
            placeholder={t("common.placeholders.search")}
            clearAccessibilityLabel={t("providerCatalog.clearSearch")}
            fullWidth
            testID="android-message-outline-search-field"
          />
        </View>
      ) : null}
      <FlatList
        key={filter ? "filtered" : "unfiltered"}
        ref={listRef}
        data={filteredRows}
        keyExtractor={outlineRowKey}
        getItemLayout={getItemLayout}
        initialScrollIndex={filter ? undefined : initialScroll.index || undefined}
        contentOffset={filter ? undefined : contentOffset}
        onScroll={onScroll}
        scrollEventThrottle={32}
        keyboardShouldPersistTaps="handled"
        renderItem={renderRow}
        ListEmptyComponent={empty}
        style={listStyle}
      />
    </>
  ) : null;

  return (
    <>
      {showBottomOutline ? (
        <View pointerEvents="box-none" style={[styles.bottomControls, { bottom: bottomOffset }]}>
          <GestureDetector gesture={scrubGesture}>
            <View
              collapsable={false}
              style={open || scrubPeeking || scrub ? undefined : styles.idleControl}
            >
              <Button
                accessibilityLabel={title}
                accessibilityState={expandedState}
                leftIcon={List}
                onPress={openList}
                onLongPress={showScrubPeek}
                style={styles.floatingButton}
                testID="mobile-chat-outline-scrub"
                variant="secondary"
              />
            </View>
          </GestureDetector>
          {!scrubPeeking || open || prompts.length < 2 || previewRadius < 0 ? null : (
            <ScrubNeighborhood
              prompts={scrub?.prompts ?? prompts}
              index={scrub?.index ?? currentIndex}
              radius={previewRadius}
              width={Math.min(284, width - 80)}
              rowHeight={previewRowHeight}
            />
          )}
        </View>
      ) : (
        <Button
          accessibilityLabel={title}
          accessibilityState={expandedState}
          leftIcon={List}
          onPress={openList}
          style={[styles.openButton, { top: topInset + NATIVE_CHAT_OUTLINE_BUTTON_GAP }]}
          testID="mobile-chat-outline-open"
          variant="secondary"
        />
      )}
      {quickActions}
      {list &&
        (android ? (
          <CenteredDialog
            onClose={close}
            maxHeight="70%"
            avoidKeyboard
            testID="android-message-outline-dialog"
          >
            {list}
          </CenteredDialog>
        ) : (
          <Modal animationType="slide" onRequestClose={close} statusBarTranslucent>
            <WindowSafeArea>
              <SafeAreaView style={styles.sheet}>{list}</SafeAreaView>
            </WindowSafeArea>
          </Modal>
        ))}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  openButton: {
    position: "absolute",
    height: NATIVE_CHAT_OUTLINE_BUTTON_HEIGHT,
    right: theme.spacing[3],
  },
  bottomControls: {
    position: "absolute",
    right: theme.spacing[3],
    alignItems: "flex-end",
  },
  idleControl: { opacity: 0.72 },
  floatingButton: {
    width: 46,
    height: 46,
    borderRadius: 23,
    ...theme.shadow.sm,
  },
  scrubPreview: {
    position: "absolute",
    bottom: "100%",
    right: 54,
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
  sheet: {
    flex: 1,
    backgroundColor: theme.colors.background,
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
  androidDay: {
    backgroundColor: theme.colors.surface2,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  androidDate: {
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
