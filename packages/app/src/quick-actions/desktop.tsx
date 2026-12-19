import { MessageNavigator } from "@/agent-stream/chat-outline/message-navigator";
import type { ChatOutline } from "@/agent-stream/chat-outline/use-chat-outline";
import { scrollArrowPosition } from "./recent-model";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useTranslation } from "react-i18next";
import Plus from "lucide-react-native/icons/plus";
import X from "lucide-react-native/icons/x";
import { useOptionalToast } from "@/contexts/toast-context";
import {
  arrows,
  directions,
  chatActions,
  bindingLabel,
  insertPhraseAction,
} from "@/quick-actions/model";
import { useQuickBindings } from "@/quick-actions/preferences";
import { RecentChats } from "@/quick-actions/recent-chats";
import { useQuickCatalog } from "@/quick-actions/catalog";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useStableEvent } from "@/hooks/use-stable-event";

import { resolveQuickDirection, type QuickDirection } from "./direction";

interface Entry {
  dir: QuickDirection;
  label: string;
}
function unavailableReason(id: string) {
  if (id === chatActions[0]) return "noBack";
  if (id === chatActions[1]) return "noForward";
  if (id === chatActions[2] || id === chatActions[3]) return "noTab";
  return "unavailable";
}

function QuickActionRow({
  entry,
  aimed,
  onRun,
}: {
  entry: Entry;
  aimed: boolean;
  onRun: (direction: QuickDirection) => void;
}) {
  const onPress = useStableEvent(() => onRun(entry.dir));
  const accessibilityState = useMemo(() => ({ selected: aimed }), [aimed]);

  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      onPress={onPress}
      style={[styles.row, aimed && styles.aimed]}
      testID={`desktop-quick-action-${entry.dir}`}
    >
      <View style={styles.arrow}>
        <Text style={styles.direction}>{arrows[entry.dir]}</Text>
      </View>
      <Text numberOfLines={2} style={styles.label}>
        {entry.label}
      </Text>
    </PressHighlight>
  );
}

export function DesktopQuickActions({ bottom, outline }: { bottom: number; outline: ChatOutline }) {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const { actions, describe } = useQuickCatalog();
  const bindings = useQuickBindings();
  const [paneWidth, setPaneWidth] = useState(0);
  const [paneHeight, setPaneHeight] = useState(0);
  const measurePane = useStableEvent((event: LayoutChangeEvent) => {
    setPaneWidth(event.nativeEvent.layout.width);
    setPaneHeight(event.nativeEvent.layout.height);
  });
  const [open, setOpen] = useState(false);
  const [aimed, setAimed] = useState<QuickDirection | null>(null);
  const direction = useRef<QuickDirection | null>(null);
  const dragged = useRef(false);
  const expanded = useMemo(() => ({ expanded: open }), [open]);
  const toggle = useStableEvent(() => setOpen((value) => !value));
  const close = useStableEvent(() => {
    setOpen(false);
    setAimed(null);
  });
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open, close]);
  const gap = outline.prompts.length ? 54 : 0;
  const offset = bottom + scrollArrowPosition(paneWidth, gap).lift;
  const run = useStableEvent((selected: QuickDirection) => {
    close();
    const id = bindings[selected];
    if (!id) return;
    if (typeof id === "object") {
      if (
        !actions.dispatch(insertPhraseAction, {
          index: directions.indexOf(selected),
        })
      ) {
        toast?.show(t("agentStream.quickDirections.unavailable"));
      }
      return;
    }
    if (!actions.dispatch(id)) {
      const message = unavailableReason(id);
      toast?.show(t(`agentStream.quickDirections.${message}` as const));
    }
  });
  const update = useStableEvent((x: number, y: number) => {
    direction.current = resolveQuickDirection(x, y);
    setAimed(direction.current);
  });
  const start = useStableEvent((x: number, y: number) => {
    dragged.current = true;
    setOpen(true);
    update(x, y);
  });
  const finish = useStableEvent((success: boolean) => {
    if (!dragged.current) return;
    dragged.current = false;
    const selected = direction.current;
    direction.current = null;
    if (success && selected) run(selected);
    else close();
  });
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .minDistance(10)
        .runOnJS(true)
        .onStart(({ translationX, translationY }) => start(translationX, translationY))
        .onUpdate(({ translationX, translationY }) => update(translationX, translationY))
        .onFinalize((_, success) => finish(success)),
    [start, update, finish],
  );
  const title = t("agentStream.quickActions");
  const entries: Entry[] = open
    ? directions.flatMap((dir) => {
        const id = bindings[dir];
        return id ? [{ dir, label: bindingLabel(id, describe) }] : [];
      })
    : [];
  const cardBottom = offset + 55;
  return (
    <View pointerEvents="box-none" style={styles.root} onLayout={measurePane}>
      <MessageNavigator bottom={offset} width={paneWidth} height={paneHeight} outline={outline} />
      <RecentChats gap={gap} bottom={offset} width={paneWidth} height={paneHeight} />
      {open ? (
        <>
          <PressHighlight
            accessible={false}
            importantForAccessibility="no"
            onPress={close}
            style={styles.backdrop}
          />
          <View
            style={[
              styles.card,
              {
                bottom: cardBottom,
                maxHeight: Math.max(82, paneHeight - cardBottom - 8),
              },
            ]}
            testID="desktop-chat-quick-actions-menu"
          >
            <Text style={styles.title}>{title}</Text>
            <ScrollView keyboardShouldPersistTaps="handled">
              {entries.map((entry) => (
                <QuickActionRow
                  key={entry.dir}
                  entry={entry}
                  aimed={aimed === entry.dir}
                  onRun={run}
                />
              ))}
            </ScrollView>
          </View>
        </>
      ) : null}
      <View
        style={[styles.trigger, { bottom: offset, marginRight: gap, opacity: open ? 1 : 0.72 }]}
      >
        <GestureDetector gesture={pan}>
          <View collapsable={false}>
            <Button
              accessibilityLabel={title}
              accessibilityState={expanded}
              leftIcon={open ? X : Plus}
              onPress={toggle}
              style={styles.button}
              testID="desktop-chat-quick-actions"
            />
          </View>
        </GestureDetector>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 },
  backdrop: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: "#0007",
  },
  trigger: { position: "absolute", right: theme.spacing[3] },
  button: { width: 46, height: 46, borderRadius: 23, ...theme.shadow.sm },
  card: {
    position: "absolute",
    right: theme.spacing[3],
    width: 250,
    maxWidth: "92%",
    padding: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    ...theme.shadow.sm,
  },
  title: {
    paddingHorizontal: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  row: {
    minHeight: 48,
    paddingHorizontal: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: "transparent",
  },
  aimed: {
    backgroundColor: theme.colors.surface3,
    borderColor: theme.colors.accent,
  },
  direction: { color: theme.colors.foreground, fontSize: theme.fontSize.lg },
  arrow: {
    width: 30,
    height: 30,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    alignItems: "center",
    justifyContent: "center",
  },
  label: {
    flex: 1,
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
}));
