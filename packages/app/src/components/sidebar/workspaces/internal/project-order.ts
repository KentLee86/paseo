import { useState, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { SidebarWorkspacePlacement } from "@/hooks/use-sidebar-workspaces-list";
import { useSidebarModelStores } from "./model-provider";
import type { SidebarSection } from "./types";
import {
  compareProjectPinOrder,
  planProjectPinReorder,
  PROJECT_WORKSPACE_PIN_KEY,
  readProjectPinRank,
  type RankedPin,
  PROJECT_WORKSPACE_PIN_RANK_KEY,
} from "@/components/sidebar/project-workspace-pin";
import {
  applySharedWorkspaceOrder,
  planSharedWorkspaceReorder,
  readWorkspaceOrderRank,
  seedSharedWorkspaceOrder,
  WORKSPACE_MANUAL_ORDER_RANK_KEY,
} from "@/components/sidebar/workspace-manual-order";
import {
  commitProjectPinOrderBatch,
  commitWorkspaceOrderBatch,
  usePendingWorkspaceOrderStore,
  type WorkspaceMetadataConfirmation,
} from "@/components/sidebar/workspace-order-sync";
import {
  mergeWithRemainder,
  moveWorkspaceToEdge,
  type WorkspaceOrderEdge,
} from "@/utils/sidebar-reorder";
import {
  applyStoredOrdering,
  buildSidebarProjectsFromStructure,
} from "@/hooks/sidebar-workspaces-view-model";
import { useSessionStore } from "@/stores/session-store";
import {
  composeWorkspaceStructure,
  selectWorkspaceStructure,
} from "@/stores/session-store-hooks/selectors";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { resolveProjectSort } from "../../sidebar-sort";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { persistRowReorder } from "./actions";
function mergeConfirmedWorkspaceMetadata(
  confirmed: readonly WorkspaceMetadataConfirmation[],
): void {
  const byServer = new Map<string, WorkspaceMetadataConfirmation[]>();
  for (const entry of confirmed) {
    const list = byServer.get(entry.serverId) ?? [];
    if (list.length === 0) byServer.set(entry.serverId, list);
    list.push(entry);
  }
  const sessionStore = useSessionStore.getState();
  for (const [serverId, entries] of byServer) {
    const session = sessionStore.sessions[serverId];
    if (!session) continue;
    const updated = entries.flatMap(({ workspaceId, metadata }) => {
      const existing = session.workspaces.get(workspaceId);
      return existing ? [{ ...existing, metadata }] : [];
    });
    if (updated.length > 0) {
      sessionStore.mergeWorkspaces(serverId, updated);
    }
  }
}

type ApplyProjectPinOrder = (
  updates: ReturnType<typeof planProjectPinReorder>,
  workspaces: readonly SidebarWorkspacePlacement[],
) => void;

type SaveWorkspaceOrder = (
  current: SidebarWorkspacePlacement[],
  next: SidebarWorkspacePlacement[],
  movedKey: string,
  rankFor: (workspaceKey: string) => number | undefined,
  applyLocal: () => void,
  initialize?: boolean,
  revertLocal?: () => void,
) => void;

type MoveProjectWorkspace = (
  projectViewKey: string,
  workspaceKey: string,
  edge: WorkspaceOrderEdge,
  applyPinOrder: ApplyProjectPinOrder,
  saveOrder: SaveWorkspaceOrder,
) => void;

function readWorkspaceMoveGroups(
  placements: readonly SidebarWorkspacePlacement[],
  sessions: ReturnType<typeof useSessionStore.getState>,
) {
  const regularKeys: string[] = [];
  const pinned: RankedPin[] = [];
  for (const { serverId, workspaceId, workspaceKey } of placements) {
    const workspace = sessions.sessions[serverId]?.workspaces.get(workspaceId);
    if (workspace?.pinnedAt) continue;
    if (workspace?.metadata?.[PROJECT_WORKSPACE_PIN_KEY] === true) {
      pinned.push({
        workspaceKey,
        rank: readProjectPinRank(workspace.metadata[PROJECT_WORKSPACE_PIN_RANK_KEY]),
      });
    } else {
      regularKeys.push(workspaceKey);
    }
  }
  return { regularKeys, pinned };
}

// Read the committed entry map on demand so live status changes do not rebuild drag handlers.
export function useProjectOrder(section: SidebarSection) {
  const stores = useSidebarModelStores();
  const toast = useToast();
  const { t } = useTranslation();
  const [workspaceListRevision, setWorkspaceListRevision] = useState(0);
  const [pinListRevision, setPinListRevision] = useState(0);
  const run = useCallback(
    (dragKeys: string[], selectedKey: string, action: "pins" | "drag" | "top" | "bottom") => {
      const { allProjects, workspaceSortSupported } = stores.displayStore.getSnapshot();
      const displayProject = allProjects.find((item) => item.viewKey === section.orderKey);
      if (!displayProject) return;
      const workspaceEntriesByKey = stores.entriesStore.getSnapshot();
      const byKey = new Map(displayProject.workspaces.map((row) => [row.workspaceKey, row]));
      const reordered = dragKeys.flatMap((key) => byKey.get(key) ?? []);
      if (reordered.length !== dragKeys.length) return;
      const pinnedWorkspaces = (section.projectPins ?? []).flatMap(
        ({ key }) => byKey.get(key) ?? [],
      );

      const rows = section.rows;
      const visibleRows = rows && rows.kind !== "collapsed" ? rows : null;
      const ordinary =
        visibleRows && "items" in visibleRows ? visibleRows.items : (visibleRows?.allItems ?? []);
      const sortableWorkspaces = ordinary.flatMap(({ key }) => byKey.get(key) ?? []);
      const onWorkspaceReorder = (viewKey: string, workspaces: SidebarWorkspacePlacement[]) =>
        persistRowReorder(
          { kind: "workspaces", viewKey },
          workspaces.map((item) => item.workspaceKey),
        );
      const onMoveProjectWorkspace: MoveProjectWorkspace = (
        projectViewKey,
        workspaceKey,
        edge,
        applyPinOrder,
        saveOrder,
      ) => {
        const view = useSidebarViewStore.getState();
        const order = useSidebarOrderStore.getState();
        const sessions = useSessionStore.getState();
        const hosts = getHostRuntimeStore().getHosts();
        let fullProjects = allProjects;
        if (view.hostFilters.length > 0) {
          const projectSort = resolveProjectSort(view.workspaceSort);
          const sort = projectSort === "manual" || workspaceSortSupported ? projectSort : undefined;
          // Include cached projects and rows on filtered hosts when switching the shared sort.
          fullProjects = buildSidebarProjectsFromStructure(
            composeWorkspaceStructure({
              structure: selectWorkspaceStructure(
                sessions,
                hosts.map((host) => host.serverId),
                sort,
              ),
              projectOrder: order.projectOrder,
              workspaceOrderByProject:
                sort === "manual" ? order.workspaceOrderByProject : undefined,
            }),
          );
        }

        const project = fullProjects.find((item) => item.viewKey === projectViewKey);
        if (!project) return;

        const { regularKeys, pinned } = readWorkspaceMoveGroups(project.workspaces, sessions);

        if (pinned.some((pin) => pin.workspaceKey === workspaceKey)) {
          const pinKeys = pinned.sort(compareProjectPinOrder).map((pin) => pin.workspaceKey);
          const next = moveWorkspaceToEdge(pinKeys, pinKeys, workspaceKey, edge);
          if (next) {
            applyPinOrder(planProjectPinReorder(pinned, next, workspaceKey), project.workspaces);
          }
          return;
        }

        const manual = view.workspaceSort === "manual";
        const placements = new Map(
          project.workspaces.map((workspace) => [workspace.workspaceKey, workspace]),
        );
        const hostProjects = new Map(project.hosts.map((host) => [host.serverId, host.projectId]));
        const rankFor = (key: string) => {
          const placement = placements.get(key);
          if (!placement) return undefined;
          const projectId = hostProjects.get(placement.serverId);
          if (!projectId) return undefined;
          const descriptor = sessions.sessions[placement.serverId]?.workspaces.get(
            placement.workspaceId,
          );
          return readWorkspaceOrderRank(
            descriptor?.metadata?.[WORKSPACE_MANUAL_ORDER_RANK_KEY],
            projectId,
          );
        };
        const localRegular = regularKeys.map((key) => placements.get(key)!);
        const regular = manual ? applySharedWorkspaceOrder(localRegular, rankFor) : localRegular;
        const workspaceKeys = project.workspaces.map((workspace) => workspace.workspaceKey);
        const orderedRegularKeys = regular.map((workspace) => workspace.workspaceKey);
        const fullOrder = applyStoredOrdering({
          items: workspaceKeys,
          storedOrder: orderedRegularKeys,
          getKey: (key) => key,
        });
        const next = moveWorkspaceToEdge(fullOrder, orderedRegularKeys, workspaceKey, edge);
        if (!next) return;
        const regularSet = new Set(regularKeys);
        const nextRegular = next
          .filter((key) => regularSet.has(key))
          .map((key) => placements.get(key)!);
        const previousSort = view.workspaceSort;
        const previousOrders = order.workspaceOrderByProject;
        const previousOrder = order.getWorkspaceOrder(projectViewKey);
        const visibleOrdinaryCount = sortableWorkspaces.length;
        const shouldExpandOnBottom =
          edge === "bottom" &&
          visibleOrdinaryCount > 7 &&
          !stores.expandedStore.getSnapshot().keys.has(projectViewKey);
        const applyLocal = () => {
          if (manual) {
            order.setWorkspaceOrder(
              projectViewKey,
              mergeWithRemainder({
                currentOrder: order.getWorkspaceOrder(projectViewKey),
                reorderedVisibleKeys: next,
              }),
            );
          } else {
            const orders = Object.fromEntries(
              fullProjects.map((item) => {
                const keys =
                  item.viewKey === projectViewKey
                    ? next
                    : item.workspaces.map((workspace) => workspace.workspaceKey);
                return [
                  item.viewKey,
                  mergeWithRemainder({
                    currentOrder: order.getWorkspaceOrder(item.viewKey),
                    reorderedVisibleKeys: keys,
                  }),
                ];
              }),
            );
            order.setWorkspaceOrders(orders);
            view.setWorkspaceSort("manual");
          }

          if (shouldExpandOnBottom) {
            if (!stores.expandedStore.getSnapshot().keys.has(projectViewKey))
              stores.toggleExpanded(projectViewKey);
          }
        };
        const revertLocal = () => {
          if (manual) {
            useSidebarOrderStore.getState().setWorkspaceOrder(projectViewKey, previousOrder);
          } else {
            useSidebarOrderStore.setState({ workspaceOrderByProject: previousOrders });
            if (useSidebarViewStore.getState().workspaceSort === "manual") {
              useSidebarViewStore.getState().setWorkspaceSort(previousSort);
            }
          }
          if (shouldExpandOnBottom) {
            if (stores.expandedStore.getSnapshot().keys.has(projectViewKey))
              stores.toggleExpanded(projectViewKey);
          }
        };
        saveOrder(regular, nextRegular, workspaceKey, rankFor, applyLocal, !manual, revertLocal);
      };

      const saveWorkspaceOrder: SaveWorkspaceOrder = (
        current,
        workspaces,
        movedKey,
        rankFor,
        applyLocal,
        initialize = false,
        revertLocal,
      ) => {
        if (
          usePendingWorkspaceOrderStore
            .getState()
            .inFlightWorkspaceOrderProjects.has(displayProject.viewKey)
        ) {
          setWorkspaceListRevision((revision) => revision + 1);
          return;
        }
        const moved = workspaces.find(({ workspaceKey }) => workspaceKey === movedKey);
        const client = moved && getHostRuntimeStore().getClient(moved.serverId);
        const projectId = displayProject.hosts.find(
          ({ serverId }) => serverId === moved?.serverId,
        )?.projectId;
        if (
          !moved ||
          !projectId ||
          client?.getLastServerInfoMessage()?.features?.entityMetadata !== true
        ) {
          applyLocal();
          return;
        }
        const updates = initialize
          ? seedSharedWorkspaceOrder(workspaces, movedKey, rankFor)
          : planSharedWorkspaceReorder(current, workspaces, movedKey, rankFor);
        if (updates.length === 0) {
          // Host interleaving is local, even when each host's own subsequence is shared.
          applyLocal();
          setWorkspaceListRevision((revision) => revision + 1);
          return;
        }

        const serverId = moved.serverId;
        const workspaceIds = new Map(
          current.map(({ workspaceKey, workspaceId }) => [workspaceKey, workspaceId]),
        );
        void commitWorkspaceOrderBatch({
          projectViewKey: displayProject.viewKey,
          projectId,
          updates,
          applyLocal,
          revertLocal,
          persist: async ({ workspaceKey, rank }) => {
            const workspaceId = workspaceIds.get(workspaceKey)!;
            const metadata = await client.setWorkspaceMetadata(workspaceId, {
              [WORKSPACE_MANUAL_ORDER_RANK_KEY]: { projectId, rank },
            });
            return { serverId, workspaceId, metadata };
          },
          mergeConfirmed: mergeConfirmedWorkspaceMetadata,
        }).catch((error) => {
          toast.error(
            error instanceof Error ? error.message : t("sidebar.workspace.toasts.hostDisconnected"),
          );
          setWorkspaceListRevision((revision) => revision + 1);
        });
      };

      const handleWorkspaceDragEnd = (
        workspaces: SidebarWorkspacePlacement[],
        movedKey: string,
      ) => {
        const previousOrder = useSidebarOrderStore
          .getState()
          .getWorkspaceOrder(displayProject.viewKey);
        saveWorkspaceOrder(
          sortableWorkspaces,
          workspaces,
          movedKey,
          (workspaceKey) => workspaceEntriesByKey.get(workspaceKey)?.workspaceOrderRank,
          () => onWorkspaceReorder(displayProject.viewKey, workspaces),
          false,
          () =>
            useSidebarOrderStore
              .getState()
              .setWorkspaceOrder(displayProject.viewKey, previousOrder),
        );
      };

      const applyProjectPinOrder: ApplyProjectPinOrder = (updates, workspaces) => {
        if (
          updates.length === 0 ||
          usePendingWorkspaceOrderStore
            .getState()
            .inFlightProjectPinProjects.has(displayProject.viewKey)
        ) {
          return;
        }
        const placements = new Map(
          workspaces.map((workspace) => [workspace.workspaceKey, workspace]),
        );
        const requests: Array<{
          workspaceKey: string;
          workspace: SidebarWorkspacePlacement;
          client: NonNullable<ReturnType<ReturnType<typeof getHostRuntimeStore>["getClient"]>>;
          rank: number;
        }> = [];
        for (const { workspaceKey, rank } of updates) {
          const workspace = placements.get(workspaceKey);
          const client = workspace && getHostRuntimeStore().getClient(workspace.serverId);
          if (!workspace || !client) {
            toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
            setPinListRevision((revision) => revision + 1);
            return;
          }
          requests.push({ workspaceKey, workspace, client, rank });
        }
        void commitProjectPinOrderBatch({
          projectViewKey: displayProject.viewKey,
          updates: requests,
          persist: async ({ workspace, client, rank }) => {
            const metadata = await client.setWorkspaceMetadata(workspace.workspaceId, {
              [PROJECT_WORKSPACE_PIN_RANK_KEY]: rank,
            });
            return { serverId: workspace.serverId, workspaceId: workspace.workspaceId, metadata };
          },
          mergeConfirmed: mergeConfirmedWorkspaceMetadata,
        }).catch((error) => {
          toast.error(
            error instanceof Error ? error.message : t("sidebar.workspace.toasts.hostDisconnected"),
          );
          setPinListRevision((revision) => revision + 1);
        });
      };
      const handleProjectPinDragEnd = (next: SidebarWorkspacePlacement[], movedKey: string) => {
        if (
          usePendingWorkspaceOrderStore
            .getState()
            .inFlightProjectPinProjects.has(displayProject.viewKey)
        ) {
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
        if (
          updates.length === 0 &&
          next.some((item, index) => item.workspaceKey !== pinnedWorkspaces[index]?.workspaceKey)
        ) {
          setPinListRevision((revision) => revision + 1);
        }
        applyProjectPinOrder(updates, pinnedWorkspaces);
      };
      const handleWorkspaceMove = (workspaceKey: string, edge: WorkspaceOrderEdge) => {
        onMoveProjectWorkspace(
          displayProject.viewKey,
          workspaceKey,
          edge,
          applyProjectPinOrder,
          saveWorkspaceOrder,
        );
      };

      if (action === "pins") handleProjectPinDragEnd(reordered, selectedKey);
      else if (action === "drag") handleWorkspaceDragEnd(reordered, selectedKey);
      else handleWorkspaceMove(selectedKey, action);
    },
    [stores, section, t, toast],
  );
  return {
    pinListRevision,
    pinDrag: useCallback((keys: string[], key: string) => run(keys, key, "pins"), [run]),
    workspaceListRevision,
    drag: useCallback((keys: string[], key: string) => run(keys, key, "drag"), [run]),
    move: useCallback((key: string, edge: WorkspaceOrderEdge) => run([], key, edge), [run]),
  };
}
