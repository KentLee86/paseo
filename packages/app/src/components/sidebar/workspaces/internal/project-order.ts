import { useState, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { SidebarWorkspacePlacement } from "@/hooks/use-sidebar-workspaces-list";
import { useSidebarModelStores } from "./model-provider";
import type { SidebarSection } from "./types";
import { planProjectPinReorder, PROJECT_WORKSPACE_PIN_RANK_KEY } from "../../project-workspace-pin";
import { planSharedWorkspaceReorder, WORKSPACE_MANUAL_ORDER_RANK_KEY } from "../../workspace-manual-order";
import { persistRowReorder } from "./actions";


// Read the committed entry map on demand so live status changes do not rebuild drag handlers.
export function useProjectOrder(section: SidebarSection) {
  const stores = useSidebarModelStores();
  const toast = useToast();
  const { t } = useTranslation();
  const savingWorkspaceOrder = useRef(false);
  const [workspaceListRevision, setWorkspaceListRevision] = useState(0);
  const updatingPins = useRef(false);
  const [pinListRevision, setPinListRevision] = useState(0);
  const run = useCallback((keys: string[], movedKey: string, action: "pins" | "drag" | "top" | "bottom") => {
    const { allProjects } = stores.displayStore.getSnapshot();
    const project = allProjects.find((item) => item.viewKey === section.orderKey);
    if (!project) return;
    const workspaceEntriesByKey = stores.entriesStore.getSnapshot();
    const placements = new Map(project.workspaces.map((row) => [row.workspaceKey, row]));
    const next = keys.flatMap((key) => placements.get(key) ?? []);
    if (next.length !== keys.length) return;
    const pinnedWorkspaces = (section.projectPins ?? []).flatMap(({ key }) => placements.get(key) ?? []);

    const rows = section.rows;
    const ordinary = rows?.kind === "all" ? rows.items : rows?.kind === "truncated" ? rows.allItems : [];
    const sortableWorkspaces = ordinary.flatMap(({ key }) => placements.get(key) ?? []);
    const onWorkspaceReorder = (viewKey: string, workspaces: SidebarWorkspacePlacement[]) =>
      persistRowReorder({ kind: "workspaces", viewKey }, workspaces.map((item) => item.workspaceKey));
  const handleWorkspaceDragEnd = (workspaces: SidebarWorkspacePlacement[], movedKey: string) => {
      if (savingWorkspaceOrder.current) {
        setWorkspaceListRevision((revision) => revision + 1);
        return;
      }
      const moved = workspaces.find(({ workspaceKey }) => workspaceKey === movedKey);
      const client = moved && getHostRuntimeStore().getClient(moved.serverId);
      const projectId = project.hosts.find(({ serverId }) => serverId === moved?.serverId)?.projectId;
      if (!projectId || client?.getLastServerInfoMessage()?.features?.entityMetadata !== true) {
        onWorkspaceReorder(project.viewKey, workspaces);
        return;
      }
      const updates = planSharedWorkspaceReorder(
        sortableWorkspaces,
        workspaces,
        movedKey,
        (workspaceKey) => workspaceEntriesByKey.get(workspaceKey)?.workspaceOrderRank,
      );
      if (updates.length === 0) {
        // Host interleaving is local, even when each host's own subsequence is shared.
        onWorkspaceReorder(project.viewKey, workspaces);
        setWorkspaceListRevision((revision) => revision + 1);
        return;
      }

      const workspaceIds = new Map(
        sortableWorkspaces.map(({ workspaceKey, workspaceId }) => [workspaceKey, workspaceId]),
      );
      savingWorkspaceOrder.current = true;
      void (async () => {
        try {
          for (const { workspaceKey, rank } of updates) {
            await client.setWorkspaceMetadata(workspaceIds.get(workspaceKey)!, {
              [WORKSPACE_MANUAL_ORDER_RANK_KEY]: { projectId, rank },
            });
          }
          onWorkspaceReorder(project.viewKey, workspaces);
        } catch (error) {
          toast.error(
            error instanceof Error ? error.message : t("sidebar.workspace.toasts.hostDisconnected"),
          );
          setWorkspaceListRevision((revision) => revision + 1);
        } finally {
          savingWorkspaceOrder.current = false;
        }
      })();
    };

  const handleProjectPinDragEnd = (next: SidebarWorkspacePlacement[], movedKey: string) => {
      if (updatingPins.current) {
        setPinListRevision((revision) => revision + 1);
        return;
      }
      const updates = planProjectPinReorder(
        pinnedWorkspaces.map(({ workspaceKey }) => ({
          workspaceKey,
          rank: workspaceEntriesByKey.get(workspaceKey)?.projectPinRank,
        })),
        next.map(({ workspaceKey }) => workspaceKey),
        movedKey,
      );
      if (updates.length === 0) {
        if (next.some((item, index) => item.workspaceKey !== pinnedWorkspaces[index]?.workspaceKey)) {
          setPinListRevision((revision) => revision + 1);
        }
        return;
      }
      updatingPins.current = true;
      void (async () => {
        try {
          const requests = updates.map(({ workspaceKey, rank }) => {
            const workspace = workspaceEntriesByKey.get(workspaceKey);
            const client = workspace && getHostRuntimeStore().getClient(workspace.serverId);
            if (!workspace?.projectPinned || !client) {
              throw new Error(t("sidebar.workspace.toasts.hostDisconnected"));
            }
            return { workspace, client, rank };
          });
          for (const { workspace, client, rank } of requests) {
            await client.setWorkspaceMetadata(workspace.workspaceId, {
              [PROJECT_WORKSPACE_PIN_RANK_KEY]: rank,
            });
          }
        } catch (error) {
          toast.error(error instanceof Error ? error.message : t("sidebar.workspace.toasts.hostDisconnected"));
          setPinListRevision((revision) => revision + 1);
        } finally {
          updatingPins.current = false;
        }
      })();
    };

    if (action === "pins") handleProjectPinDragEnd(next, movedKey);
    else if (action === "drag") handleWorkspaceDragEnd(next, movedKey);
  }, [stores, section, t, toast]);
  return {
    pinListRevision,
    pinDrag: useCallback((keys: string[], key: string) => run(keys, key, "pins"), [run]),
    workspaceListRevision,
    drag: useCallback((keys: string[], key: string) => run(keys, key, "drag"), [run]),
  };
}
