import { useCallback, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { isAndroid } from "@/constants/platform";
import { confirmAndroidWorkspaceArchive } from "@/workspace/android-archive-dialog";
import { useToast } from "@/contexts/toast-context";
import {
  buildWorktreeArchiveRiskReasons,
  confirmRiskyWorktreeArchive,
  DEFAULT_WORKTREE_ARCHIVE_WARNING_LABELS,
  readWorktreeArchiveRisk,
  type WorktreeArchiveWarningLabels,
} from "@/git/worktree-archive-warning";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { archiveWorkspaceWithUndo, supportsWorkspaceArchiveUndo } from "@/workspace/archive-undo";
import {
  archiveWorkspaceOptimistically,
  findListedWorkspace,
  isWorkspaceArchiveAttemptPending,
  isWorkspaceArchiveIndicatorVisible,
  runWorkspaceArchiveAttempt,
  subscribeWorkspaceArchiveAttempts,
  type WorkspaceArchiveConfirmContext,
  type WorkspaceArchiveTarget,
} from "@/workspace/workspace-archive";

function purgeArchivedWorkspaceState(input: { serverId: string; workspaceId: string }): void {
  const workspaceKey = buildWorkspaceTabPersistenceKey(input);
  if (workspaceKey) {
    useWorkspaceLayoutStore.getState().purgeWorkspace(workspaceKey);
  }
}

export interface ArchiveWorkspaceInput {
  serverId: string;
  workspaceId: string;
  workspaceKind: WorkspaceDescriptor["workspaceKind"];
  workspaceDirectory: string;
  name: string;
  /** Labels the warning's line counts. Whether to warn comes from the host's git state. */
  diffStat?: { additions: number; deletions: number } | null;
  warningLabels?: WorktreeArchiveWarningLabels;
  /** Runs once the archive starts, with the workspace being archived. */
  onArchiveStarted: (workspace: WorkspaceArchiveTarget) => void;
  onSetHiding?: (hiding: boolean) => void;
}

export interface WorkspaceArchiveController {
  archive: () => void;
  /** True from the press until the archive starts or you cancel it, wherever it was pressed. */
  isConfirming: boolean;
  /** True only after a brief delay while waiting on the host's pre-archive check. */
  isShowingArchiveIndicator: boolean;
}

export function useWorkspaceArchive(input: ArchiveWorkspaceInput): WorkspaceArchiveController {
  const {
    serverId,
    workspaceId,
    workspaceKind,
    workspaceDirectory,
    name,
    diffStat,
    warningLabels = DEFAULT_WORKTREE_ARCHIVE_WARNING_LABELS,
    onArchiveStarted,
    onSetHiding,
  } = input;
  const { t } = useTranslation();
  const toast = useToast();
  // The archive starts after the host answers and you confirm. By then you may have opened another
  // workspace, so the redirect reads the selection from the latest render.
  const onArchiveStartedRef = useRef(onArchiveStarted);
  onArchiveStartedRef.current = onArchiveStarted;

  const archiveWorkspaceRecord = useCallback(
    async (options?: { force: boolean }) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) {
        toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
        return;
      }
      const workspace = { serverId, workspaceId };
      onSetHiding?.(true);
      try {
        onArchiveStartedRef.current(workspace);
        if (supportsWorkspaceArchiveUndo(serverId)) {
          await archiveWorkspaceWithUndo({
            client,
            workspace,
            force: options?.force,
            toast,
            onArchiveCommitted: () => purgeArchivedWorkspaceState(workspace),
          });
        } else {
          // COMPAT(workspaceArchiveUndo): hosts before v0.15.3 cannot undo; remove after 2027-05-06.
          await archiveWorkspaceOptimistically({ client, workspace, force: options?.force });
          purgeArchivedWorkspaceState(workspace);
        }
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : t("sidebar.workspace.toasts.archiveFailed"),
        );
      } finally {
        onSetHiding?.(false);
      }
    },
    [onSetHiding, serverId, t, toast, workspaceId],
  );

  // Ask the host what the archive would lose. The sidebar may not have loaded Git status.
  const confirmWorkspaceArchive = useCallback(
    async (context: WorkspaceArchiveConfirmContext): Promise<{ force: boolean } | null> => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) {
        toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
        return null;
      }
      const risk =
        workspaceKind === "worktree"
          ? await readWorktreeArchiveRisk(client, workspaceDirectory).catch((error: unknown) => {
              toast.error(
                error instanceof Error
                  ? error.message
                  : t("sidebar.workspace.toasts.archiveFailed"),
              );
              return null;
            })
          : { isDirty: false, aheadOfOrigin: null };
      if (!risk) {
        return null;
      }
      const input = { workspaceName: name, diffStat, ...risk };
      const confirmed = isAndroid
        ? await confirmOnAndroid()
        : await confirmRiskyWorktreeArchive(input, warningLabels, {
            onPromptOpen: context.onAwaitingConfirmation,
          });

      function confirmOnAndroid() {
        context.onAwaitingConfirmation();
        return confirmAndroidWorkspaceArchive({
          title: warningLabels.title(name),
          reasons: buildWorktreeArchiveRiskReasons(input, warningLabels),
          serverId,
          workspaceId,
          projectKey: findListedWorkspace({ serverId, workspaceId })?.project?.projectKey,
        });
      }
      return confirmed ? { force: risk.isDirty === true } : null;
    },
    [
      diffStat,
      name,
      serverId,
      t,
      toast,
      warningLabels,
      workspaceDirectory,
      workspaceId,
      workspaceKind,
    ],
  );

  const readIsConfirming = useCallback(
    () => isWorkspaceArchiveAttemptPending({ serverId, workspaceId }),
    [serverId, workspaceId],
  );
  const isConfirming = useSyncExternalStore(
    subscribeWorkspaceArchiveAttempts,
    readIsConfirming,
    readIsConfirming,
  );
  const readIsShowingArchiveIndicator = useCallback(
    () => isWorkspaceArchiveIndicatorVisible({ serverId, workspaceId }),
    [serverId, workspaceId],
  );
  const isShowingArchiveIndicator = useSyncExternalStore(
    subscribeWorkspaceArchiveAttempts,
    readIsShowingArchiveIndicator,
    readIsShowingArchiveIndicator,
  );

  const archive = useCallback(() => {
    void runWorkspaceArchiveAttempt({
      workspace: { serverId, workspaceId },
      confirm: isAndroid || workspaceKind === "worktree" ? confirmWorkspaceArchive : undefined,
      archive: archiveWorkspaceRecord,
    });
  }, [archiveWorkspaceRecord, confirmWorkspaceArchive, serverId, workspaceId, workspaceKind]);

  return {
    archive,
    isConfirming,
    isShowingArchiveIndicator,
  };
}
