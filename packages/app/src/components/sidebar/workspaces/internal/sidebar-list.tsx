import { applySharedWorkspaceOrder, planSharedWorkspaceReorder, WORKSPACE_MANUAL_ORDER_RANK_KEY } from "../../workspace-manual-order";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { planProjectPinReorder, PROJECT_WORKSPACE_PIN_RANK_KEY } from "../../project-workspace-pin";
import { useCallback, useEffect, useMemo, type MutableRefObject, type ReactNode } from "react";
import { View } from "react-native";
import type { GestureType } from "react-native-gesture-handler";
import { StyleSheet } from "react-native-unistyles";
import {
  SidebarListScroll,
  useSidebarListBottomInsets,
} from "@/components/sidebar/sidebar-list-scroll";
import { SidebarToastStage } from "@/components/sidebar/sidebar-toast-region";
import { useSidebarWorkspacePinController } from "@/hooks/use-sidebar-workspace-pin";
import { registerSidebarVisibleWorkspaceKeysReader } from "@/sidebar-selection";
import { persistRowReorder, persistSectionReorder, toggleSidebarFold } from "./actions";
import { useSidebarModelStores, useSidebarVisualSnapshot } from "./model-provider";
import { collectVisibleKeys } from "./projection";
import { SidebarSectionView, type SidebarSectionCallbacks } from "./sidebar-section";
import { SidebarWorkspaceSwitchProvider } from "./sidebar-workspace-switch-context";
import type { Fold, SectionOrder } from "./types";

export interface SidebarWorkspaceListProps {
  /** Called before navigating to a new-workspace creation route (never for workspace switching). */
  onBeforeCreateNavigate?: () => void;
  onAddProject?: () => void;
  onImportSession?: () => void;
  /** Gesture ref for coordinating with parent gestures (e.g., sidebar close). */
  parentGestureRef?: MutableRefObject<GestureType | undefined>;
  dragGestureHostActive?: boolean;
  /** Scrolls ahead of the first section. */
  leading?: ReactNode;
}

/**
 * The single generic sidebar workspace list. Renders `SidebarSection[]` from the unified
 * projection strictly from section data and declared capabilities.
 */
export function SidebarWorkspaceList({
  onBeforeCreateNavigate,
  onAddProject,
  onImportSession,
  parentGestureRef,
  dragGestureHostActive,
  leading,
}: SidebarWorkspaceListProps) {
  const stores = useSidebarModelStores();
  const { projection, scrollResetVersion } = useSidebarVisualSnapshot();
  const { toasts: toastsEnd } = useSidebarListBottomInsets();
  const toastAreaStyle = useMemo(() => [styles.toastArea, { bottom: toastsEnd }], [toastsEnd]);
  const onToggleWorkspacePin = useSidebarWorkspacePinController();

  // Supply committed visible keys directly from the external snapshot stores (zero render-time refs).
  useEffect(() => {
    return registerSidebarVisibleWorkspaceKeysReader(() =>
      collectVisibleKeys(
        stores.visualStore.getSnapshot().projection.sections,
        stores.selectionStore.getEffectiveKey(),
      ),
    );
  }, [stores]);

  const onToggleFold = useCallback((fold: Fold) => {
    toggleSidebarFold(fold);
  }, []);

  const onToggleMore = useCallback(
    (expandKey: string) => {
      stores.toggleExpanded(expandKey);
    },
    [stores],
  );

  const toast = useToast();
  const { t } = useTranslation();
  const onReorderRows = useCallback<SidebarSectionCallbacks["onReorderRows"]>((order, keys, movedKey, current) => {
    if (order.kind === "projectPins") {
      const entries = stores.entriesStore.getSnapshot();
      const updates = planProjectPinReorder(current.map(({ key }) => ({
        workspaceKey: key, rank: entries.get(key)?.projectPinRank,
      })), keys, movedKey);
      void (async () => {
        for (const { workspaceKey, rank } of updates) {
          const entry = entries.get(workspaceKey);
          const client = entry && getHostRuntimeStore().getClient(entry.serverId);
          if (!client || !entry?.projectPinned) throw new Error(t("sidebar.workspace.toasts.hostDisconnected"));
          await client.setWorkspaceMetadata(entry.workspaceId, { [PROJECT_WORKSPACE_PIN_RANK_KEY]: rank });
        }
      })().catch((error) => toast.error(String(error)));
      return;
    }
    if (order.kind === "workspaces") {
      const entries = stores.entriesStore.getSnapshot();
      const project = stores.displayStore.getSnapshot().allProjects.find((item) => item.viewKey === order.viewKey);
      const moved = entries.get(movedKey);
      const projectId = project?.hosts.find((host) => host.serverId === moved?.serverId)?.projectId;
      const client = moved && getHostRuntimeStore().getClient(moved.serverId);
      if (project && projectId && client?.getLastServerInfoMessage()?.features?.entityMetadata) {
        const rankFor = (key: string) => entries.get(key)?.workspaceOrderRank;
        const regular = project.workspaces.filter(({ workspaceKey }) => {
          const entry = entries.get(workspaceKey);
          return entry && !entry.pinnedAt && !entry.projectPinned;
        });
        const next = keys.flatMap((key) => entries.get(key) ?? []);
        const updates = planSharedWorkspaceReorder(applySharedWorkspaceOrder(regular, rankFor), next, movedKey, rankFor);
        void (async () => {
          for (const { workspaceKey, rank } of updates) {
            await client.setWorkspaceMetadata(entries.get(workspaceKey)!.workspaceId, {
              [WORKSPACE_MANUAL_ORDER_RANK_KEY]: { projectId, rank },
            });
          }
        })().catch((error) => toast.error(String(error)));
      }
    }
    persistRowReorder(order, keys);
  }, [stores, t, toast]);

  const onReorderSections = useCallback((order: SectionOrder, reorderedVisibleKeys: string[]) => {
    persistSectionReorder(order, reorderedVisibleKeys);
  }, []);

  const callbacks = useMemo<SidebarSectionCallbacks>(
    () => ({
      onToggleFold,
      onToggleMore,
      onReorderRows,
      onReorderSections,
      onToggleWorkspacePin,
      onBeforeCreateNavigate,
      onAddProject,
      onImportSession,
      parentGestureRef,
      dragGestureHostActive,
    }),
    [
      dragGestureHostActive,
      onAddProject,
      onBeforeCreateNavigate,
      onImportSession,
      onReorderRows,
      onReorderSections,
      onToggleFold,
      onToggleMore,
      onToggleWorkspacePin,
      parentGestureRef,
    ],
  );

  return (
    <SidebarWorkspaceSwitchProvider>
      <View style={styles.container}>
        <View style={styles.listArea}>
          <SidebarListScroll
            leading={leading}
            testID={projection.scrollTestID}
            scrollResetKey={scrollResetVersion}
          >
            {projection.sections.map((section) => (
              <SidebarSectionView key={section.key} section={section} callbacks={callbacks} />
            ))}
          </SidebarListScroll>
        </View>
        <View style={toastAreaStyle} pointerEvents="box-none">
          <SidebarToastStage />
        </View>
      </View>
    </SidebarWorkspaceSwitchProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  listArea: {
    flex: 1,
    minHeight: 0,
  },
  toastArea: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
});
