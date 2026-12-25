import { resolveWorkspaceMapKeyByIdentity } from "@/utils/workspace-identity";
import {
  commitProjectPinOrderBatch,
  commitWorkspaceOrderBatch,
  usePendingWorkspaceOrderStore,
  type WorkspaceMetadataConfirmation,
} from "@/components/sidebar/workspace-order-sync";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import type { SidebarWorkspacePlacement } from "@/hooks/use-sidebar-workspaces-list";
import { resolveProjectSort } from "../../sidebar-sort";
import type { SidebarModelStores } from "./model-provider";
import type { SidebarSectionCallbacks } from "./sidebar-section";
import { persistRowReorder } from "./actions";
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
function workspaceById(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  workspaceId: string,
) {
  const workspaces = state.sessions[serverId]?.workspaces;
  const key = resolveWorkspaceMapKeyByIdentity({ workspaces, workspaceId });
  return key ? workspaces?.get(key) : undefined;
}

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
      const existing = workspaceById(sessionStore, serverId, workspaceId);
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

function readWorkspaceMoveGroups(
  placements: readonly SidebarWorkspacePlacement[],
  sessions: ReturnType<typeof useSessionStore.getState>,
) {
  const regularKeys: string[] = [];
  const pinned: RankedPin[] = [];
  for (const { serverId, workspaceId, workspaceKey } of placements) {
    const workspace = workspaceById(sessions, serverId, workspaceId);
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

export function useProjectOrder(stores: SidebarModelStores) {
  const toast = useToast();
  const { t } = useTranslation();
  const reorder = useCallback(
    (
      projectViewKey: string,
      targetKey: string,
      action: { edge: WorkspaceOrderEdge } | { keys: string[]; pins: boolean },
    ) => {
      const { allProjects, workspaceSortSupported } = stores.displayStore.getSnapshot();
      const view = useSidebarViewStore.getState();
      const order = useSidebarOrderStore.getState();
      const sessions = useSessionStore.getState();
      let fullProjects = allProjects;
      if (view.hostFilters.length > 0) {
        const projectSort = resolveProjectSort(view.workspaceSort);
        const sort = projectSort === "manual" || workspaceSortSupported ? projectSort : undefined;
        // Include cached projects and rows on filtered hosts when switching the shared sort.
        fullProjects = buildSidebarProjectsFromStructure(
          composeWorkspaceStructure({
            structure: selectWorkspaceStructure(
              sessions,
              getHostRuntimeStore()
                .getHosts()
                .map((host) => host.serverId),
              sort,
            ),
            projectOrder: order.projectOrder,
            workspaceOrderByProject: sort === "manual" ? order.workspaceOrderByProject : undefined,
          }),
        );
      }

      const project = fullProjects.find((item) => item.viewKey === projectViewKey);
      if (!project) return;

      const saveOrder: SaveWorkspaceOrder = (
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
            .inFlightWorkspaceOrderProjects.has(project.viewKey)
        ) {
          return;
        }
        const moved = workspaces.find(({ workspaceKey }) => workspaceKey === movedKey);
        const client = moved && getHostRuntimeStore().getClient(moved.serverId);
        const projectId = project.hosts.find(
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
          return;
        }

        const serverId = moved.serverId;
        const workspaceIds = new Map(
          current.map(({ workspaceKey, workspaceId }) => [workspaceKey, workspaceId]),
        );
        void commitWorkspaceOrderBatch({
          projectViewKey: project.viewKey,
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
        });
      };
      const applyPinOrder: ApplyProjectPinOrder = (updates, workspaces) => {
        if (
          updates.length === 0 ||
          usePendingWorkspaceOrderStore.getState().inFlightProjectPinProjects.has(project.viewKey)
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
            return;
          }
          requests.push({ workspaceKey, workspace, client, rank });
        }
        void commitProjectPinOrderBatch({
          projectViewKey: project.viewKey,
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
        });
      };
      const { regularKeys, pinned } = readWorkspaceMoveGroups(project.workspaces, sessions);
      const edge = "edge" in action ? action.edge : null;
      if ("keys" in action && action.pins !== pinned.some((pin) => pin.workspaceKey === targetKey))
        return;
      if (pinned.some((pin) => pin.workspaceKey === targetKey)) {
        const pinKeys = pinned.sort(compareProjectPinOrder).map((pin) => pin.workspaceKey);
        const next =
          "keys" in action
            ? action.keys
            : moveWorkspaceToEdge(pinKeys, pinKeys, targetKey, action.edge);
        if (next) {
          const visible = new Set(next);
          applyPinOrder(
            planProjectPinReorder(
              pinned.filter((pin) => visible.has(pin.workspaceKey)),
              next,
              targetKey,
            ),
            project.workspaces,
          );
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
        const descriptor = workspaceById(sessions, placement.serverId, placement.workspaceId);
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

      if (!orderedRegularKeys.includes(targetKey)) return;
      if ("keys" in action) {
        if (!manual || action.keys.some((key) => !placements.has(key))) return;
        const previous = order.getWorkspaceOrder(projectViewKey);
        saveOrder(
          regular,
          action.keys.map((key) => placements.get(key)!),
          targetKey,
          rankFor,
          () => persistRowReorder({ kind: "workspaces", viewKey: projectViewKey }, action.keys),
          false,
          () => order.setWorkspaceOrder(projectViewKey, previous),
        );
        return;
      }
      const next = moveWorkspaceToEdge(fullOrder, orderedRegularKeys, targetKey, action.edge);
      if (!next) return;
      const regularSet = new Set(regularKeys);
      const nextRegular = next
        .filter((key) => regularSet.has(key))
        .map((key) => placements.get(key)!);
      const previousSort = view.workspaceSort;
      const previousOrders = order.workspaceOrderByProject;
      const previousOrder = order.getWorkspaceOrder(projectViewKey);
      const shouldExpandOnBottom =
        edge === "bottom" &&
        regular.length > 7 &&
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

        if (shouldExpandOnBottom) stores.toggleExpanded(projectViewKey);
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

        if (shouldExpandOnBottom && stores.expandedStore.getSnapshot().keys.has(projectViewKey)) {
          stores.toggleExpanded(projectViewKey);
        }
      };
      saveOrder(regular, nextRegular, targetKey, rankFor, applyLocal, !manual, revertLocal);
    },
    [stores, t, toast],
  );
  const onMove = useCallback<SidebarSectionCallbacks["onMove"]>(
    (viewKey, key, edge) => {
      reorder(viewKey, key, { edge });
    },
    [reorder],
  );
  const onReorderRows = useCallback<SidebarSectionCallbacks["onReorderRows"]>(
    (order, keys, movedKey) => {
      if (order.kind === "pins") persistRowReorder(order, keys);
      else reorder(order.viewKey, movedKey, { keys, pins: order.kind === "projectPins" });
    },
    [reorder],
  );
  return { onMove, onReorderRows };
}
