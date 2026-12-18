import { router } from "expo-router";
import { clearSharedPayloads, getSharedPayloads } from "expo-sharing";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import Star from "lucide-react-native/icons/star";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppState, Linking, Platform, Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useToast } from "@/contexts/toast-context";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { useProjects } from "@/hooks/use-projects";
import {
  buildDraftStoreKey,
  buildNewWorkspaceDraftKey,
  generateDraftId,
} from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { addAndroidShareToDraft } from "./android-share-draft";
import { useAndroidShareFavoritesStore } from "./android-share-favorites-store";
import {
  buildShareProjectKey,
  filterShareDestinations,
  getShareChatDate,
  isAndroidShareLink,
  isSmallJobsProject,
  parseAndroidShare,
  sortShareProjectRows,
  type AndroidShare,
} from "./android-share-model";

const SNAP_POINTS = ["74%", "92%"];

export function AndroidSharePicker() {
  return Platform.OS === "android" ? <IncomingShareListener /> : null;
}

function IncomingShareListener() {
  const { t } = useTranslation();
  const toast = useToast();
  const [queue, setQueue] = useState<AndroidShare[]>([]);
  const [draftsReady, setDraftsReady] = useState(() => useDraftStore.persist.hasHydrated());
  const share = queue[0];

  useEffect(() => {
    const unsubscribe = useDraftStore.persist.onFinishHydration(() => setDraftsReady(true));
    if (useDraftStore.persist.hasHydrated()) setDraftsReady(true);
    return unsubscribe;
  }, []);

  useEffect(() => {
    function readShare(shareLink = false) {
      try {
        const payloads = getSharedPayloads();
        if (!payloads.length) return;
        // Consume the native intent now so a second share can be queued while this one is open.
        clearSharedPayloads();
        const next = parseAndroidShare(payloads);
        if (next.text || next.files.length > 0) {
          setQueue((pending) => [...pending, next]);
        } else {
          toast.error(t("androidShare.unreadable"));
        }
      } catch {
        if (shareLink) toast.error(t("androidShare.unreadable"));
      }
    }

    readShare();
    void Linking.getInitialURL()
      .then((url) => {
        if (url && isAndroidShareLink(url)) readShare(true);
      })
      .catch(() => {});
    const retryTimers = [150, 500, 1200].map((delay) =>
      setTimeout(() => readShare(), delay),
    );
    const urls = Linking.addEventListener("url", ({ url }) => {
      if (isAndroidShareLink(url)) readShare(true);
    });
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") readShare();
    });
    return () => {
      for (const timer of retryTimers) clearTimeout(timer);
      urls.remove();
      app.remove();
    };
  }, [t, toast]);

  return share ? (
    <ShareDestinationSheet
      share={share}
      ready={draftsReady}
      onClose={() => setQueue((pending) => pending.slice(1))}
    />
  ) : null;
}

function ShareDestinationSheet({
  share,
  ready,
  onClose,
}: {
  share: AndroidShare;
  ready: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { theme } = useUnistyles();
  const [page, setPage] = useState<"chats" | "projects">("chats");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false);
  const { agents, isInitialLoad } = useAggregatedAgents({ demand: page === "chats" });
  const { projects, isLoading } = useProjects({ enabled: page === "projects" });
  const favoriteProjectKeys = useAndroidShareFavoritesStore((state) => state.favoriteProjectKeys);
  const toggleFavoriteProject = useAndroidShareFavoritesStore(
    (state) => state.toggleFavoriteProject,
  );
  const moveFavoriteProject = useAndroidShareFavoritesStore((state) => state.moveFavoriteProject);
  const loading = page === "chats" ? isInitialLoad : isLoading;
  const timeFormat = new Intl.DateTimeFormat(i18n.language, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  function showPage(next: "chats" | "projects") {
    if (busyRef.current) return;
    setPage(next);
    setQuery("");
    setError("");
  }

  async function choose(serverId: string, draftKey: string, open: () => void) {
    if (!ready || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await addAndroidShareToDraft({ share, serverId, draftKey });
      showCompletedShare();
      open();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("androidShare.unreadable"));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function showCompletedShare() {
    setPage("chats");
    setQuery("");
    onClose();
  }

  const chatRows = agents
    .slice()
    .sort((a, b) => getShareChatDate(b).getTime() - getShareChatDate(a).getTime())
    .map((agent) => ({
      agent,
      title:
        agent.title?.trim() ||
        agent.cwd.split(/[\\/]/).filter(Boolean).at(-1) ||
        t("androidShare.untitled"),
    }));

  const favoriteKeySet = new Set(favoriteProjectKeys);

  const projectRows = sortShareProjectRows(
    projects.flatMap((project) =>
      project.hosts.map((host) => ({
        key: buildShareProjectKey(host.serverId, host.projectId),
        host,
        isOnline: host.isOnline,
        title: project.projectCustomName || project.projectName,
        preferred: isSmallJobsProject(project.projectName, host.projectName, host.repoRoot),
      })),
    ),
    favoriteProjectKeys,
  );

  const chats = filterShareDestinations(chatRows, query, ({ agent, title }) => [
    title,
    agent.cwd,
    agent.serverLabel,
  ]);
  const destinations = filterShareDestinations(projectRows, query, ({ host, title }) => [
    title,
    host.projectName,
    host.repoRoot,
    host.serverName,
  ]);
  const visibleOnlineFavoriteKeys = destinations
    .filter((row) => row.isOnline && favoriteKeySet.has(row.key))
    .map((row) => row.key);
  const visibleOfflineFavoriteKeys = destinations
    .filter((row) => !row.isOnline && favoriteKeySet.has(row.key))
    .map((row) => row.key);

  return (
    <AdaptiveModalSheet
      visible
      testID="android-share-picker"
      onClose={() => {
        if (!busyRef.current) showCompletedShare();
      }}
      header={{
        title: t(page === "chats" ? "androidShare.recentChats" : "androidShare.projects"),
        back: page === "projects" ? { onPress: () => showPage("chats") } : undefined,
        search: {
          onChange: setQuery,
          resetKey: page,
          placeholder: t(
            page === "chats" ? "androidShare.searchChats" : "androidShare.searchProjects",
          ),
          testID: "android-share-search",
        },
      }}
      snapPoints={SNAP_POINTS}
    >
      <View style={styles.content}>
        {share.text || share.files.length > 0 ? (
          <View style={styles.summary}>
            {share.text ? (
              <Text style={styles.subtitle} numberOfLines={2}>
                {share.text}
              </Text>
            ) : null}
            {share.files.length > 0 ? (
              <Text style={styles.subtitle}>
                {t("androidShare.files", { count: share.files.length })}
              </Text>
            ) : null}
          </View>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        {busy ? (
          <Text accessibilityLiveRegion="polite" style={styles.subtitle}>
            {t("androidShare.adding")}
          </Text>
        ) : null}
        {page === "chats" ? (
          <DestinationRow
            title={t("androidShare.newAgent")}
            onPress={() => showPage("projects")}
            disabled={busy}
            testID="android-share-new-agent"
            accent
          />
        ) : null}
        {loading && (page === "chats" ? chats.length === 0 : destinations.length === 0) ? (
          <LoadingSpinner color={theme.colors.foregroundMuted} />
        ) : page === "chats" ? (
          chats.length > 0 ? (
            chats.map(({ agent, title }) => {
              const workspaceName = agent.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? agent.cwd;
              return (
                <DestinationRow
                  key={`${agent.serverId}:${agent.id}`}
                  hostLabel={agent.serverLabel}
                  hostMeta={timeFormat.format(getShareChatDate(agent))}
                  title={title}
                  subtitle={workspaceName !== title ? workspaceName : undefined}
                  disabled={busy || !ready}
                  testID={`android-share-chat-${agent.id}`}
                  onPress={() =>
                    void choose(
                      agent.serverId,
                      buildDraftStoreKey({
                        serverId: agent.serverId,
                        agentId: agent.id,
                      }),
                      () => navigateToAgent({ serverId: agent.serverId, agentId: agent.id }),
                    )
                  }
                />
              );
            })
          ) : (
            <Text style={styles.empty}>{t("androidShare.noChats")}</Text>
          )
        ) : destinations.length > 0 ? (
          destinations.map(({ key, host, title }) => {
            const isFavorite = favoriteKeySet.has(key);
            const groupFavorites = host.isOnline
              ? visibleOnlineFavoriteKeys
              : visibleOfflineFavoriteKeys;
            const groupIndex = isFavorite ? groupFavorites.indexOf(key) : -1;
            const canMoveUp = groupIndex > 0;
            const canMoveDown = groupIndex >= 0 && groupIndex < groupFavorites.length - 1;
            return (
              <ProjectDestinationRow
                key={key}
                hostName={host.serverName}
                isOnline={host.isOnline}
                title={title}
                subtitle={host.repoRoot}
                disabled={busy || !ready || !host.isOnline}
                actionsDisabled={busy}
                isFavorite={isFavorite}
                canMoveUp={canMoveUp}
                canMoveDown={canMoveDown}
                onToggleFavorite={() => toggleFavoriteProject(key)}
                onMoveUp={() => moveFavoriteProject(key, "up", groupFavorites)}
                onMoveDown={() => moveFavoriteProject(key, "down", groupFavorites)}
                testID={`android-share-project-${host.projectId}`}
                onPress={() => {
                  const draftId = generateDraftId();
                  const route = buildNewWorkspaceRoute({
                    serverId: host.serverId,
                    sourceDirectory: host.repoRoot,
                    displayName: title,
                    projectId: host.projectId,
                    draftId,
                  });
                  void choose(host.serverId, buildNewWorkspaceDraftKey(draftId), () =>
                    router.push(route),
                  );
                }}
              />
            );
          })
        ) : (
          <Text style={styles.empty}>{t("androidShare.noProjects")}</Text>
        )}
      </View>
    </AdaptiveModalSheet>
  );
}

function DestinationRow({
  hostLabel,
  hostMeta,
  title,
  subtitle,
  onPress,
  disabled,
  testID,
  accent,
}: {
  hostLabel?: string;
  hostMeta?: string;
  title: string;
  subtitle?: string;
  onPress: () => void;
  disabled: boolean;
  testID: string;
  accent?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        hostLabel ? styles.splitRow : styles.row,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      {hostLabel ? (
        <View style={styles.hostColumn}>
          <Text style={styles.hostName} numberOfLines={1}>
            {hostLabel}
          </Text>
          {hostMeta ? (
            <Text style={styles.hostMeta} numberOfLines={1}>
              {hostMeta}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View style={hostLabel ? styles.workspaceColumn : undefined}>
        <Text style={accent ? styles.accent : styles.title} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function ProjectDestinationRow({
  hostName,
  isOnline,
  title,
  subtitle,
  onPress,
  disabled,
  actionsDisabled,
  isFavorite,
  canMoveUp,
  canMoveDown,
  onToggleFavorite,
  onMoveUp,
  onMoveDown,
  testID,
}: {
  hostName: string;
  isOnline: boolean;
  title: string;
  subtitle?: string;
  onPress: () => void;
  disabled: boolean;
  actionsDisabled: boolean;
  isFavorite: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onToggleFavorite: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  testID: string;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();

  return (
    <View style={styles.projectRow}>
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        onPress={onPress}
        testID={testID}
        style={({ pressed }) => [
          styles.projectMain,
          pressed && styles.pressed,
          disabled && styles.disabled,
        ]}
      >
        <View style={styles.hostColumn}>
          <View style={styles.hostNameRow}>
            <View
              style={[
                styles.statusDot,
                isOnline ? styles.statusDotOnline : styles.statusDotOffline,
              ]}
            />
            <Text style={styles.hostName} numberOfLines={1}>
              {hostName}
            </Text>
          </View>
          {!isOnline ? (
            <Text style={styles.hostMeta} numberOfLines={1}>
              offline
            </Text>
          ) : null}
        </View>
        <View style={styles.workspaceColumn}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {subtitle ? (
            <Text style={styles.subtitle} numberOfLines={1} ellipsizeMode="middle">
              {subtitle}
            </Text>
          ) : null}
        </View>
      </Pressable>
      <View style={styles.projectActions}>
        {isFavorite ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("androidShare.moveFavoriteUp")}
              disabled={actionsDisabled || !canMoveUp}
              onPress={onMoveUp}
              hitSlop={4}
              testID={`${testID}-move-up`}
              style={({ pressed }) => [
                styles.iconButton,
                pressed && styles.pressed,
                (actionsDisabled || !canMoveUp) && styles.iconDisabled,
              ]}
            >
              <ChevronUp size={15} color={theme.colors.foregroundMuted} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("androidShare.moveFavoriteDown")}
              disabled={actionsDisabled || !canMoveDown}
              onPress={onMoveDown}
              hitSlop={4}
              testID={`${testID}-move-down`}
              style={({ pressed }) => [
                styles.iconButton,
                pressed && styles.pressed,
                (actionsDisabled || !canMoveDown) && styles.iconDisabled,
              ]}
            >
              <ChevronDown size={15} color={theme.colors.foregroundMuted} />
            </Pressable>
          </>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(
            isFavorite ? "androidShare.unfavoriteProject" : "androidShare.favoriteProject",
          )}
          accessibilityState={{ selected: isFavorite }}
          disabled={actionsDisabled}
          onPress={onToggleFavorite}
          hitSlop={4}
          testID={`${testID}-favorite`}
          style={({ pressed }) => [
            styles.iconButton,
            pressed && styles.pressed,
            actionsDisabled && styles.iconDisabled,
          ]}
        >
          <Star
            size={16}
            color={isFavorite ? theme.colors.accent : theme.colors.foregroundMuted}
            fill={isFavorite ? theme.colors.accent : "none"}
          />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[2], paddingBottom: theme.spacing[3] },
  summary: { gap: theme.spacing[1], paddingVertical: theme.spacing[2] },
  row: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    minHeight: 46,
    justifyContent: "center",
    gap: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface1,
  },
  splitRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    minHeight: 50,
    gap: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface1,
  },
  projectRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 50,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface1,
    overflow: "hidden",
  },
  projectMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    gap: theme.spacing[2],
  },
  hostColumn: {
    width: 92,
    flexShrink: 0,
    paddingRight: theme.spacing[2],
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
    justifyContent: "center",
    gap: 2,
  },
  hostNameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  statusDotOnline: {
    backgroundColor: theme.colors.statusSuccess,
  },
  statusDotOffline: {
    backgroundColor: theme.colors.foregroundMuted,
  },
  hostName: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: 12,
    fontWeight: "600",
  },
  hostMeta: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
  },
  workspaceColumn: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
    gap: 2,
  },
  projectActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingRight: theme.spacing[2],
  },
  iconButton: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  iconDisabled: { opacity: 0.3 },
  pressed: { backgroundColor: theme.colors.surface2 },
  disabled: { opacity: 0.6 },
  title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" },
  accent: { color: theme.colors.accent, fontSize: 15, fontWeight: "600" },
  subtitle: { color: theme.colors.foregroundMuted, fontSize: 12 },
  empty: { color: theme.colors.foregroundMuted, fontSize: 14, paddingVertical: theme.spacing[3] },
  error: { color: theme.colors.statusDanger, fontSize: 14 },
}));
