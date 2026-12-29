import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ScrollView, View } from "react-native";
import { Archive } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { CenteredDialog } from "@/components/ui/centered-dialog";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { countArchivedWorkspaceChats } from "./archived-chat-count";

interface ArchiveDialogInput {
  title: string;
  reasons: string[];
  serverId: string;
  workspaceId: string;
  projectKey?: string;
}

type ArchiveDialogRequest = ArchiveDialogInput & { resolve: (confirmed: boolean) => void };

let activeRequest: ArchiveDialogRequest | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  for (const listener of listeners) listener();
}

function readRequest() {
  return activeRequest;
}

function answer(request: ArchiveDialogRequest, confirm: boolean) {
  if (activeRequest !== request) return;
  activeRequest = null;
  notify();
  request.resolve(confirm);
}

/** Keeps confirmation attached to its original workspace when its menu unmounts. */
export function confirmAndroidWorkspaceArchive(input: ArchiveDialogInput): Promise<boolean> {
  return new Promise((resolve) => {
    activeRequest?.resolve(false);
    activeRequest = { ...input, resolve };
    notify();
  });
}

export function AndroidArchiveDialogHost() {
  const request = useSyncExternalStore(subscribe, readRequest, readRequest);
  return request ? <AndroidArchiveDialog request={request} /> : null;
}

type CountState = { request: ArchiveDialogRequest; value: number | null } | null;

function AndroidArchiveDialog({ request }: { request: ArchiveDialogRequest }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<CountState>(null);
  const cancel = useCallback(() => answer(request, false), [request]);
  const confirm = useCallback(() => answer(request, true), [request]);

  useEffect(() => {
    const client = getHostRuntimeStore().getClient(request.serverId);
    if (!client) {
      setResult({ request, value: null });
      return;
    }
    const controller = new AbortController();
    void countArchivedWorkspaceChats(
      client,
      request.workspaceId,
      request.projectKey,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) setResult({ request, value });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ request, value: null });
      });
    return () => controller.abort();
  }, [request]);

  const labels = "workspace.git.actions.archiveWarning";
  const countLabel =
    result?.request !== request
      ? t(`${labels}.archivedChatCountLoading`)
      : result.value === null
        ? t(`${labels}.archivedChatCountUnavailable`)
        : t(`${labels}.archivedChatCount`, { count: result.value });

  return (
    <CenteredDialog onClose={cancel} testID="android-workspace-archive-dialog">
      <ScrollView style={styles.content} contentContainerStyle={styles.contentInsets}>
        <Text accessibilityRole="header" style={styles.title}>
          {request.title}
        </Text>
        <Text style={styles.body}>{t(`${labels}.workspaceArchiveDescription`)}</Text>
        {request.reasons.length ? (
          <View style={styles.warning}>
            {request.reasons.map((reason) => (
              <Text key={reason} style={styles.body}>
                {reason}
              </Text>
            ))}
          </View>
        ) : null}
      </ScrollView>
      <View style={styles.footer}>
        <Button
          onPress={cancel}
          size="sm"
          variant="ghost"
          testID="android-workspace-archive-cancel"
        >
          {t(`${labels}.cancel`)}
        </Button>
        <View style={styles.confirmGroup}>
          <Text
            accessibilityLiveRegion="polite"
            style={styles.count}
            testID="android-workspace-archive-count"
          >
            {countLabel}
          </Text>
          <Button
            leftIcon={Archive}
            onPress={confirm}
            size="sm"
            variant={request.reasons.length ? "destructive" : "default"}
            testID="android-workspace-archive-confirm"
          >
            {t(`${labels}.confirm`)}
          </Button>
        </View>
      </View>
    </CenteredDialog>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { flexGrow: 0, flexShrink: 1 },
  contentInsets: { padding: theme.spacing[4], gap: theme.spacing[3] },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.semibold,
  },
  body: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  warning: {
    gap: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing[3],
    backgroundColor: theme.colors.surface2,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    borderTopWidth: 1,
    borderColor: theme.colors.border,
  },
  confirmGroup: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
    flex: 1,
    minWidth: 0,
  },
  count: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    textAlign: "right",
    fontSize: theme.fontSize.sm,
  },
}));
