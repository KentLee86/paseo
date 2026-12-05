import { List, X } from "lucide-react-native";
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  FlatList,
  Modal,
  View,
  useWindowDimensions,
  type ListRenderItem,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { WindowSafeArea } from "@/window-layout";
import { useStreamTopOverlayInset } from "../top-overlay";
import { NATIVE_CHAT_OUTLINE_BUTTON_GAP, NATIVE_CHAT_OUTLINE_BUTTON_HEIGHT } from "./geometry";
import {
  buildOutlineRows,
  captureOutlineAnchor,
  layoutOutlineRows,
  restoreOutlineAnchor,
  type OutlineListAnchor,
  type OutlineRow,
} from "./mobile-outline-model";
import type { ActivePromptSource, ChatOutlinePrompt } from "./model";

export interface ChatOutlineRailProps {
  prompts: ChatOutlinePrompt[];
  activePrompt: ActivePromptSource;
  onJumpToPrompt: (seq: number) => void;
}

const outlineRowKey = (row: OutlineRow) => row.key;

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
      <View style={[styles.day, { height }]}>
        <Text accessibilityRole="header" style={styles.timestamp}>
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

export function ChatOutlineRail({ prompts, activePrompt, onJumpToPrompt }: ChatOutlineRailProps) {
  const { t } = useTranslation();
  const topInset = useStreamTopOverlayInset();
  const title = t("settings.appearance.chatOutline.title");
  const [open, setOpen] = useState(false);
  const activeSeq = useSyncExternalStore(activePrompt.subscribe, activePrompt.getActiveSeq);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [initialScroll, setInitialScroll] = useState({ index: 0, offset: 0 });
  const anchorRef = useRef<OutlineListAnchor | null>(null);
  const { fontScale } = useWindowDimensions();
  const rows = useMemo(() => buildOutlineRows(prompts), [prompts]);
  const layouts = useMemo(() => layoutOutlineRows(rows, fontScale), [rows, fontScale]);
  const close = useCallback(() => setOpen(false), []);
  const openList = useCallback(() => {
    setInitialScroll(restoreOutlineAnchor(rows, layouts, anchorRef.current));
    setOpen(true);
  }, [rows, layouts]);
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
      const anchor = captureOutlineAnchor(rows, layouts, event.nativeEvent.contentOffset.y);
      if (anchor) anchorRef.current = anchor;
    },
    [rows, layouts],
  );
  const onSelect = useCallback(
    (seq: number) => {
      setSelectedSeq(seq);
      close();
      onJumpToPrompt(seq);
    },
    [close, onJumpToPrompt],
  );
  const renderRow = useCallback<ListRenderItem<OutlineRow>>(
    ({ item, index }) => (
      <OutlineRowView
        row={item}
        height={layouts[index].length}
        selected={item.kind === "prompt" && (selectedSeq ?? activeSeq) === item.prompt.seq}
        onSelect={onSelect}
      />
    ),
    [activeSeq, selectedSeq, layouts, onSelect],
  );

  if (prompts.length === 0) return null;

  return (
    <>
      <Button
        accessibilityLabel={title}
        accessibilityState={expandedState}
        leftIcon={List}
        onPress={openList}
        style={[styles.openButton, { top: topInset + NATIVE_CHAT_OUTLINE_BUTTON_GAP }]}
        testID="mobile-chat-outline-open"
        variant="secondary"
      />
      {open ? (
        <Modal animationType="slide" onRequestClose={close} statusBarTranslucent>
          <WindowSafeArea>
            <SafeAreaView style={styles.sheet}>
              <View style={styles.header}>
                <Text accessibilityRole="header" style={styles.heading}>
                  {title}
                </Text>
                <Button
                  accessibilityLabel={t("common.actions.close")}
                  leftIcon={X}
                  onPress={close}
                  variant="ghost"
                />
              </View>
              <FlatList
                data={rows}
                keyExtractor={outlineRowKey}
                getItemLayout={getItemLayout}
                initialScrollIndex={initialScroll.index || undefined}
                contentOffset={contentOffset}
                onScroll={onScroll}
                scrollEventThrottle={32}
                keyboardShouldPersistTaps="handled"
                renderItem={renderRow}
              />
            </SafeAreaView>
          </WindowSafeArea>
        </Modal>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  openButton: {
    position: "absolute",
    height: NATIVE_CHAT_OUTLINE_BUTTON_HEIGHT,
    right: theme.spacing[3],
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
  heading: {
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
  preview: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  timestamp: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
