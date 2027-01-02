import { useState, useRef, useMemo, useEffect } from "react";
import {
  View,
  FlatList,
  useWindowDimensions,
  type AccessibilityActionEvent,
  type ListRenderItemInfo,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import History from "lucide-react-native/icons/rotate-ccw-clock";
import X from "lucide-react-native/icons/x";
import * as Haptics from "expo-haptics";
import Folder from "lucide-react-native/icons/folder";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { CenteredDialog } from "@/components/ui/centered-dialog";
import { PressHighlight } from "@/components/ui/press-highlight";
import { supportsTouchHaptics } from "@/constants/touch-timing";
import { useStableEvent } from "@/hooks/use-stable-event";
import { getStatusBucketLabel } from "@/hooks/sidebar-status-view-model";
import { resolveAgentLabel } from "@/panels/tab-labels";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { selectAgentTurnPresentation, useSessionStore, type Agent } from "@/stores/session-store";
import { countAwaitedAgents } from "@getpaseo/protocol/agent-state-bucket";
import { baseColors, type Theme } from "@/styles/theme";
import { deriveSidebarStateBucket, type SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { useOptionalToast } from "@/contexts/toast-context";
import type { ChatVisit } from "./history";
import { useVisits, useSnippets, agentFor, ensurePreview } from "./recent-store";
import {
  type Snippets,
  recentMessageTime,
  recentPreviewRadius,
  visitKey,
  recentIndex,
  recentInset,
} from "./recent-model";

const WorkspaceIcon = withUnistyles(Folder);
const workspaceColor = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

function PreviewText({ snippets }: { snippets: Snippets | undefined }) {
  const { t } = useTranslation();
  if (!snippets?.sent && !snippets?.reply)
    return <Text style={styles.empty}>{t("agentStream.recentChats.empty")}</Text>;
  return (
    <View style={styles.messages}>
      {snippets.sent ? (
        <View style={styles.line}>
          <Text style={styles.author}>{t("agentStream.recentChats.sent")}</Text>
          <Text style={styles.snippet} numberOfLines={1}>
            {snippets.sent.text || t("agentStream.recentChats.attachment")}
          </Text>
        </View>
      ) : null}
      {snippets.reply ? (
        <View style={styles.line}>
          <Text style={[styles.author, styles.assistant]}>
            {t("agentStream.recentChats.reply")}
          </Text>
          <Text style={styles.reply} numberOfLines={1}>
            {snippets.reply.text}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function WorkspaceLine({
  workspace,
  current,
  snippets,
}: {
  workspace: string;
  current: boolean;
  snippets?: Snippets;
}) {
  const { t } = useTranslation();
  const time = recentMessageTime(snippets);
  return (
    <View style={styles.line}>
      {current ? (
        <Text style={styles.current}>{t("agentStream.recentChats.current")}</Text>
      ) : (
        <WorkspaceIcon size={13} uniProps={workspaceColor} />
      )}
      <Text numberOfLines={1} style={styles.workspace}>
        {workspace}
      </Text>
      {time ? <Text style={styles.time}>{time}</Text> : null}
    </View>
  );
}

function RecentStatus({ status }: { status: SidebarStateBucket | null }) {
  const { t } = useTranslation();
  const label = status ? getStatusBucketLabel(status, t) : t("common.connectionStatus.offline");
  if (status === "done" || status === "attention") {
    const review = status === "attention";
    return (
      <View
        testID={`recent-status-${status}`}
        style={[styles.badge, review ? styles.reviewFill : styles.doneFill]}
      >
        <Text
          numberOfLines={1}
          style={[styles.status, review ? styles.reviewText : styles.doneText]}
        >
          {label}
        </Text>
      </View>
    );
  }
  return (
    <Text
      style={[
        styles.status,
        status === "running" && styles.running,
        (status === "failed" || status === "needs_input") && styles.urgent,
      ]}
    >
      {label}
    </Text>
  );
}

/** Same rule as the tab and sidebar: only an open turn is running, not background work. */
function recentAgentStatus(status: Agent["status"], turnActive: boolean): Agent["status"] {
  if (turnActive) return "running";
  return status === "running" ? "idle" : status;
}

function RecentItem({
  visit,
  current,
  selected,
  onSelect,
}: {
  visit: ChatVisit;
  current: boolean;
  selected: boolean;
  onSelect?: (visit: ChatVisit) => void;
}) {
  const { t } = useTranslation();
  const { serverId, agentId, workspaceId } = visit;
  const online = useHostRuntimeIsConnected(serverId);
  useEffect(() => {
    ensurePreview(visit);
  }, [visit, online]);
  const snippets = useSnippets((state) => state[visitKey(visit)]);
  const { name, workspace, status } = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      const agent = agentFor(session, agentId);
      const ws = session?.workspaces.get(agent?.workspaceId ?? workspaceId);
      const active = selectAgentTurnPresentation(session, agentId).isActive;
      return {
        name: resolveAgentLabel(agent?.title),
        workspace: ws?.title || ws?.name || agent?.cwd.split(/[\\/]/).pop() || workspaceId,
        status: agent
          ? deriveSidebarStateBucket({
              status: recentAgentStatus(agent.status, active),
              pendingPermissionCount: agent.pendingPermissions.length,
              waitingOn: countAwaitedAgents(agent),
              requiresAttention: agent.requiresAttention,
              attentionReason: agent.attentionReason,
            })
          : null,
      };
    }),
  );
  const choose = useStableEvent(() => onSelect?.(visit));
  const content = (
    <View style={[styles.item, selected && styles.selected]}>
      <View style={styles.line}>
        <Text style={styles.chatTitle} numberOfLines={onSelect ? 2 : 1}>
          {name || t("agentStream.recentChats.untitled")}
        </Text>
        <RecentStatus status={online ? status : null} />
      </View>
      <WorkspaceLine workspace={workspace} current={current} snippets={snippets} />
      <PreviewText snippets={snippets} />
    </View>
  );
  return onSelect ? (
    <PressHighlight accessibilityRole="button" testID={`recent-chat-${agentId}`} onPress={choose}>
      {content}
    </PressHighlight>
  ) : (
    content
  );
}

const TAP_LIMIT_MS = 280;
const activateActions = [{ name: "activate" }] as const;

interface Peek {
  visits: ChatVisit[];
  index: number;
}
export function RecentChats({
  gap = 0,
  bottom,
  width,
  height,
}: {
  gap?: number;
  bottom: number;
  width: number;
  height: number;
}) {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const [open, setOpen] = useState(false);
  const [peek, setPeek] = useState<Peek | null>(null);
  const gestureState = useRef<Peek | null>(null);
  const visits = useVisits();
  const visible = useSessionStore(
    useShallow((state) =>
      visits.filter((v) => {
        const session = state.sessions[v.serverId];
        return session && !agentFor(session, v.agentId)?.archivedAt;
      }),
    ),
  );
  const close = useStableEvent(() => setOpen(false));
  const activate = useStableEvent((event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === "activate") setOpen(true);
  });
  const choose = useStableEvent((visit: ChatVisit) => {
    close();
    if (visible[0] && visitKey(visit) === visitKey(visible[0])) return;
    const session = useSessionStore.getState().sessions[visit.serverId];
    if (!session || agentFor(session, visit.agentId)?.archivedAt) {
      toast?.show(t("agentStream.recentChats.unavailable"));
      return;
    }
    navigateToAgent({ ...visit, asTab: true });
  });
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearHold = useStableEvent(() => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  });
  useEffect(() => clearHold, [clearHold]);
  const begin = useStableEvent(() => {
    clearHold();
    if (!visible.length) return;
    gestureState.current = { visits: visible, index: 0 };
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      setPeek(gestureState.current);
    }, TAP_LIMIT_MS);
  });
  const move = useStableEvent((distance: number) => {
    clearHold();
    const state = gestureState.current;
    if (!state) return;
    const index = recentIndex(distance, state.visits.length);
    if (index !== state.index) {
      gestureState.current = { ...state, index };
      if (supportsTouchHaptics) void Haptics.selectionAsync().catch(() => {});
    }
    setPeek(gestureState.current);
  });
  const finish = useStableEvent((success: boolean, distance: number) => {
    clearHold();
    const state = gestureState.current;
    gestureState.current = null;
    setPeek(null);
    if (!success || !state) return;
    const index = recentIndex(distance, state.visits.length);
    if (index > 0) choose(state.visits[index]);
  });
  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .maxPointers(1)
      .activeOffsetY([-10, 10])
      .failOffsetX([-22, 22])
      .runOnJS(true)
      .onBegin(begin)
      .onStart(({ translationY }) => move(translationY))
      .onUpdate(({ translationY }) => move(translationY))
      .onFinalize(({ translationY }, success) => finish(success, translationY));
    // Only a short, stationary touch can open the list. A pan owns the release
    // even when the user slides back to the current chat.
    const tap = Gesture.Tap()
      .maxDuration(TAP_LIMIT_MS)
      .maxDistance(10)
      .runOnJS(true)
      .onEnd((_, success) => {
        if (success) setOpen(true);
      });
    return Gesture.Exclusive(pan, tap);
  }, [begin, move, finish]);
  const render = useStableEvent(({ item, index }: ListRenderItemInfo<ChatVisit>) => (
    <RecentItem visit={item} current={index === 0} selected={index === 0} onSelect={choose} />
  ));
  const space = height - bottom - 62;
  const { fontScale } = useWindowDimensions();
  const radius = recentPreviewRadius(space, fontScale);
  const title = t("agentStream.recentChats.title");
  return (
    <>
      <View
        style={[
          styles.trigger,
          {
            bottom: bottom + 2,
            marginRight: recentInset + gap,
            opacity: peek || open ? 1 : 0.72,
          },
        ]}
      >
        <GestureDetector gesture={gesture}>
          <View
            accessible
            collapsable={false}
            accessibilityRole="button"
            accessibilityLabel={title}
            accessibilityActions={activateActions}
            onAccessibilityAction={activate}
            testID="recent-chats"
          >
            <View pointerEvents="none" style={styles.button}>
              <History size={20} color={styles.icon.color} />
            </View>
          </View>
        </GestureDetector>
      </View>
      {peek && !open && space > 95 ? (
        <View
          pointerEvents="none"
          testID="recent-preview"
          style={[
            styles.preview,
            {
              bottom: bottom + 54,
              width: Math.min(340, Math.max(1, width - 24)),
              maxHeight: space,
            },
          ]}
        >
          <View style={styles.header}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.status}>
              {peek.index + 1} / {peek.visits.length}
            </Text>
          </View>
          {peek.visits
            .slice(Math.max(0, peek.index - radius), peek.index + radius + 1)
            .map((_, i, rows) => rows[rows.length - i - 1])
            .map((v) => (
              <RecentItem
                key={visitKey(v)}
                visit={v}
                current={v === peek.visits[0]}
                selected={v === peek.visits[peek.index]}
              />
            ))}
        </View>
      ) : null}
      {open ? (
        <CenteredDialog testID="recent-dialog" onClose={close} maxHeight="78%">
          <View style={styles.header}>
            <View style={styles.line}>
              <Text accessibilityRole="header" style={styles.title}>
                {title}
              </Text>
              <Text style={styles.count}>{visible.length}</Text>
            </View>
            <Button
              leftIcon={X}
              accessibilityLabel={t("common.actions.close")}
              variant="ghost"
              onPress={close}
            />
          </View>
          <View style={styles.guide}>
            <Text style={styles.hint}>{t("agentStream.recentChats.drag")}</Text>
          </View>
          <FlatList
            data={visible}
            keyExtractor={visitKey}
            renderItem={render}
            initialNumToRender={6}
            windowSize={5}
            keyboardShouldPersistTaps="handled"
            style={styles.list}
          />
        </CenteredDialog>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  trigger: { position: "absolute", right: theme.spacing[3] },
  button: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
    ...theme.shadow.sm,
  },
  icon: { color: theme.colors.foreground },
  preview: {
    position: "absolute",
    right: theme.spacing[3],
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: "hidden",
    ...theme.shadow.sm,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
  },
  list: { flexShrink: 1 },
  count: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    fontWeight: "600",
  },
  chatTitle: {
    flex: 1,
    fontSize: theme.fontSize.content,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  current: {
    color: theme.colors.accentBright,
    fontWeight: "600",
    fontSize: theme.fontSize.sm,
  },
  time: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  messages: { gap: theme.spacing[1], marginTop: theme.spacing[1] },
  author: {
    minWidth: 30,
    fontSize: theme.fontSize.sm,
    fontWeight: "600",
    color: theme.colors.foregroundMuted,
  },
  assistant: { color: theme.colors.accentBright },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  item: {
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[2],
    marginHorizontal: theme.spacing[2],
    marginBottom: theme.spacing[2],
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface1,
    paddingHorizontal: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  selected: {
    backgroundColor: theme.colors.surfaceSelected,
    borderColor: theme.colors.accentBright,
  },
  line: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  title: {
    fontWeight: "600",
    fontSize: theme.fontSize.content,
    color: theme.colors.foreground,
  },
  workspace: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  status: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: "600",
  },
  badge: {
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[0.5],
  },
  reviewFill: { backgroundColor: baseColors.amber[500] },
  reviewText: { color: baseColors.zinc[900] },
  doneFill: { backgroundColor: baseColors.green[800] },
  doneText: { color: baseColors.green[100] },
  running: { color: theme.colors.accent },
  urgent: { color: theme.colors.destructive },
  guide: { paddingHorizontal: theme.spacing[4] },
  hint: {
    paddingBottom: theme.spacing[3],
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  snippet: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  reply: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
}));
