import { useMemo, useRef, useState } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowUp, Copy, MessageSquarePlus, Plus, X } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { Theme } from "@/styles/theme";
import {
  quickActionPosition,
  resolveQuickDirection,
  type QuickDirection,
} from "./mobile-outline-model";

const glyphColor = (theme: Theme) => ({ color: theme.colors.foreground });
const entries = [
  {
    dir: "up",
    label: "workspace.tabs.actions.newAgent",
    Icon: withUnistyles(MessageSquarePlus, glyphColor),
    Arrow: withUnistyles(ArrowUp, glyphColor),
  },
  {
    dir: "left",
    label: "workspace.tabs.menu.copyAgentId",
    Icon: withUnistyles(Copy, glyphColor),
    Arrow: withUnistyles(ArrowLeft, glyphColor),
  },
] as const;

type Entry = (typeof entries)[number];

function QuickActionRow({
  entry,
  aimed,
  onRun,
}: {
  entry: Entry;
  aimed: boolean;
  onRun: (direction: QuickDirection) => void;
}) {
  const { t } = useTranslation();
  const onPress = useStableEvent(() => onRun(entry.dir));
  const accessibilityState = useMemo(() => ({ selected: aimed }), [aimed]);
  const { Icon, Arrow } = entry;
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      onPress={onPress}
      style={[styles.row, aimed && styles.aimed]}
      testID={`mobile-quick-action-${entry.dir}`}
    >
      <View style={styles.icon}>
        <Icon size={16} />
      </View>
      <Text numberOfLines={2} style={styles.label}>
        {t(entry.label)}
      </Text>
      <View style={styles.arrow}>
        <Arrow size={17} />
      </View>
    </PressHighlight>
  );
}

export function MobileQuickActions({
  bottom,
  onOpenNewAgent,
  onCopyAgentId,
}: {
  bottom: number;
  onOpenNewAgent: () => void;
  onCopyAgentId: () => void;
}) {
  const { t } = useTranslation();
  const [paneWidth, setPaneWidth] = useState(0);
  const measurePane = useStableEvent((event: LayoutChangeEvent) =>
    setPaneWidth(event.nativeEvent.layout.width),
  );
  const { inset, lift } = quickActionPosition(paneWidth);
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
  const run = useStableEvent((selected: QuickDirection) => {
    close();
    const actions: Partial<Record<QuickDirection, () => void>> = {
      up: onOpenNewAgent,
      left: onCopyAgentId,
    };
    actions[selected]?.();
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
  return (
    <View pointerEvents="box-none" style={styles.root} onLayout={measurePane}>
      {open ? (
        <>
          <PressHighlight
            accessible={false}
            importantForAccessibility="no"
            onPress={close}
            style={styles.backdrop}
          />
          <View
            style={[styles.card, { bottom: bottom + lift + 55 }]}
            testID="mobile-chat-quick-actions-menu"
          >
            <Text style={styles.title}>{title}</Text>
            {entries.map((entry) => (
              <QuickActionRow
                key={entry.dir}
                entry={entry}
                aimed={aimed === entry.dir}
                onRun={run}
              />
            ))}
          </View>
        </>
      ) : null}
      <View
        style={[
          styles.trigger,
          { bottom: bottom + lift, marginRight: inset, opacity: open ? 1 : 0.72 },
        ]}
      >
        <GestureDetector gesture={pan}>
          <View collapsable={false}>
            <Button
              accessibilityLabel={title}
              accessibilityState={expanded}
              leftIcon={open ? X : Plus}
              onPress={toggle}
              style={styles.button}
              testID="mobile-chat-quick-actions"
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
  aimed: { backgroundColor: theme.colors.surface3, borderColor: theme.colors.accent },
  icon: {
    width: 30,
    height: 30,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface3,
    alignItems: "center",
    justifyContent: "center",
  },
  arrow: {
    width: 30,
    height: 30,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { flex: 1, fontSize: theme.fontSize.base, color: theme.colors.foreground },
}));
