import List from "lucide-react-native/icons/list";
import Search from "lucide-react-native/icons/search";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useOptionalPaneContext } from "@/panels/pane-context";
import { WindowSafeArea } from "@/window-layout";
import { useStreamTopOverlayInset } from "../top-overlay";
import { NATIVE_CHAT_OUTLINE_BUTTON_GAP, NATIVE_CHAT_OUTLINE_BUTTON_HEIGHT } from "./geometry";
import {
  buildOutlineRows,
  captureOutlineAnchor,
  filterOutlinePrompts,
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

function OutlineDialogHeader({
  title,
  showSearch,
  searchOpen,
  onSearch,
  onClose,
}: {
  title: string;
  showSearch: boolean;
  searchOpen: boolean;
  onSearch: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const searchState = useMemo(() => ({ expanded: searchOpen }), [searchOpen]);
  return (
    <View style={styles.header}>
      <Text accessibilityRole="header" style={styles.heading}>
        {title}
      </Text>
      <View style={styles.headerActions}>
        {showSearch ? (
          <Button
            accessibilityLabel={t("common.actions.search")}
            accessibilityState={searchState}
            leftIcon={Search}
            onPress={onSearch}
            variant={searchOpen ? "secondary" : "ghost"}
            testID="android-message-outline-search-button"
          />
        ) : null}
        <Button
          accessibilityLabel={t("common.actions.close")}
          leftIcon={X}
          onPress={onClose}
          variant="ghost"
        />
      </View>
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
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<EditingTextInputHandle>(null);
  const listRef = useRef<FlatList<OutlineRow>>(null);
  const pane = useOptionalPaneContext();
  const copyCurrentAgentId = useStableEvent(() => {
    if (agentId) void pane?.commands.copyAgentId?.(agentId);
  });
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [scrub, setScrub] = useState<{ index: number; count: number; preview: string } | null>(
    null,
  );
  const scrubSession = useRef<{
    prompts: ChatOutlinePrompt[];
    start: number;
    current: number;
    before: number | null;
  } | null>(null);
  const [initialScroll, setInitialScroll] = useState({ index: 0, offset: 0 });
  const anchorRef = useRef<OutlineListAnchor | null>(null);
  const { fontScale, height } = useWindowDimensions();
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
    if (searchOpen) Keyboard.dismiss();
    setSearchOpen(false);
    setQuery("");
    setOpen(false);
  }, [searchOpen]);
  useEffect(() => {
    if (!open || !searchOpen) return;
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, searchOpen]);
  useEffect(() => {
    if (filter) listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [filter]);

  const toggleSearch = useCallback(() => {
    if (searchOpen) {
      Keyboard.dismiss();
      setQuery("");
      setSearchOpen(false);
      return;
    }
    setInitialScroll(restoreOutlineAnchor(filteredRows, layouts, anchorRef.current));
    setSearchOpen(true);
  }, [filteredRows, layouts, searchOpen]);
  const openList = useCallback(() => {
    setSelectedSeq((previous) => previous ?? activePrompt.getActiveSeq());
    setInitialScroll(restoreOutlineAnchor(filteredRows, layouts, anchorRef.current));
    setOpen(true);
  }, [activePrompt, filteredRows, layouts]);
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
      if (filter) anchorRef.current = { key: String(seq), within: 0 };
      close();
      onJumpToPrompt(seq);
    },
    [close, filter, onJumpToPrompt],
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
    setScrub({ index, count: session.prompts.length, preview: prompt.preview });
    onJumpToPrompt(prompt.seq);
  });
  const startScrub = useStableEvent((distance: number) => {
    const actual = activePrompt.getActiveSeq();
    const start = prompts.findIndex((prompt) => prompt.seq === actual);
    const index = start < 0 ? prompts.length - 1 : start;
    const prompt = prompts[index];
    if (!prompt) return;
    scrubSession.current = { prompts, start: index, current: index, before: selectedSeq };
    setScrub({ index, count: prompts.length, preview: prompt.preview });
    moveScrub(distance);
  });
  const finishScrub = useStableEvent((commit: boolean) => {
    const session = scrubSession.current;
    if (!session) return;
    scrubSession.current = null;
    setScrub(null);
    if (!commit) {
      if (session.current !== session.start) onJumpToPrompt(session.prompts[session.start].seq);
      setSelectedSeq(session.before);
      return;
    }
    if (session.current !== session.start) {
      const seq = session.prompts[session.current].seq;
      anchorRef.current = { key: String(seq), within: 0 };
      setSelectedSeq(seq);
    }
  });
  const scrubGesture = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .activeOffsetY([-10, 10])
        .failOffsetX([-18, 18])
        .runOnJS(true)
        .onStart(({ translationY }) => startScrub(translationY))
        .onUpdate(({ translationY }) => moveScrub(translationY))
        .onFinalize((_, success) => finishScrub(success)),
    [finishScrub, moveScrub, startScrub],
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

  if (prompts.length === 0) return null;

  const showBottomOutline = android && bottomOffset !== undefined;
  const list = open ? (
    <>
      <OutlineDialogHeader
        title={title}
        showSearch={android}
        searchOpen={searchOpen}
        onSearch={toggleSearch}
        onClose={close}
      />
      {searchOpen ? (
        <View style={styles.search}>
          <SearchField
            ref={searchRef}
            value={query}
            onChangeText={setQuery}
            placeholder={t("common.placeholders.search")}
            clearAccessibilityLabel={t("sessions.actions.clearSearch")}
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
            <View collapsable={false}>
              <Button
                accessibilityLabel={title}
                accessibilityState={expandedState}
                leftIcon={List}
                onPress={openList}
                style={styles.floatingButton}
                testID="mobile-chat-outline-scrub"
                variant="secondary"
              />
            </View>
          </GestureDetector>
          {scrub ? (
            <View pointerEvents="none" style={styles.scrubPreview}>
              <Text style={styles.timestamp}>{`${scrub.index + 1} / ${scrub.count}`}</Text>
              <Text numberOfLines={2} style={styles.preview}>
                {scrub.preview}
              </Text>
            </View>
          ) : null}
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
      {showBottomOutline &&
      agentId &&
      pane?.host === "main" &&
      pane.commands.openNewAgent &&
      pane.commands.copyAgentId ? (
        <MobileQuickActions
          bottom={bottomOffset + 54}
          onOpenNewAgent={pane.commands.openNewAgent}
          onCopyAgentId={copyCurrentAgentId}
        />
      ) : null}
      {list &&
        (android ? (
          <CenteredDialog
            onClose={close}
            maxHeight="70%"
            avoidKeyboard={searchOpen}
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
    width: 240,
    marginBottom: theme.spacing[2],
    gap: theme.spacing[1],
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    ...theme.shadow.sm,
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
  headerActions: { flexDirection: "row", alignItems: "center" },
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
