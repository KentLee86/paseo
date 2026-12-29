import List from "lucide-react-native/icons/list";
import X from "lucide-react-native/icons/x";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { FlatList, type ListRenderItem, Modal, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { WindowSafeArea } from "@/window-layout";
import { useStreamTopOverlayInset } from "../top-overlay";
import { NATIVE_CHAT_OUTLINE_BUTTON_GAP, NATIVE_CHAT_OUTLINE_BUTTON_HEIGHT } from "./geometry";
import type { ActivePromptSource, ChatOutlinePrompt } from "./model";

export interface ChatOutlineRailProps {
  prompts: ChatOutlinePrompt[];
  activePrompt: ActivePromptSource;
  onJumpToPrompt: (seq: number) => void;
}

export function ChatOutlineRail({ prompts, activePrompt, onJumpToPrompt }: ChatOutlineRailProps) {
  const { t } = useTranslation();
  const topInset = useStreamTopOverlayInset();
  const title = t("settings.appearance.chatOutline.title");
  const [open, setOpen] = useState(false);
  const activeSeq = useSyncExternalStore(activePrompt.subscribe, activePrompt.getActiveSeq);
  const newestFirst = useMemo(() => prompts.toReversed(), [prompts]);
  const close = useCallback(() => setOpen(false), []);
  const show = useCallback(() => setOpen(true), []);
  const state = useMemo(() => ({ expanded: open }), [open]);
  const jump = useCallback(
    (seq: number) => {
      close();
      onJumpToPrompt(seq);
    },
    [close, onJumpToPrompt],
  );
  const renderItem = useCallback<ListRenderItem<ChatOutlinePrompt>>(
    ({ item }) => <PromptRow item={item} selected={activeSeq === item.seq} jump={jump} />,
    [activeSeq, jump],
  );

  if (prompts.length === 0) return null;

  return (
    <>
      <Button
        accessibilityLabel={title}
        accessibilityState={state}
        leftIcon={List}
        onPress={show}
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
                data={newestFirst}
                keyExtractor={promptKey}
                keyboardShouldPersistTaps="handled"
                renderItem={renderItem}
              />
            </SafeAreaView>
          </WindowSafeArea>
        </Modal>
      ) : null}
    </>
  );
}

function promptKey(item: ChatOutlinePrompt) {
  return String(item.seq);
}

function PromptRow({
  item,
  selected,
  jump,
}: {
  item: ChatOutlinePrompt;
  selected: boolean;
  jump: (seq: number) => void;
}) {
  const state = useMemo(() => ({ selected }), [selected]);
  const handlePress = useCallback(() => jump(item.seq), [item.seq, jump]);
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityState={state}
      onPress={handlePress}
      style={styles.prompt}
      testID={`mobile-chat-outline-prompt-${item.seq}`}
    >
      {item.preview ? <Text style={styles.preview}>{item.preview}</Text> : null}
      <Text style={styles.timestamp}>{new Date(item.timestamp).toLocaleString()}</Text>
    </PressHighlight>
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
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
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
