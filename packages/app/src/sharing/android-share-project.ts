import { router } from "expo-router";
import { usePanelStore } from "@/stores/panel-store";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";

export function openSharedProjectDraft(input: {
  serverId: string;
  sourceDirectory: string;
  displayName: string;
  projectId: string;
  draftId: string;
}) {
  usePanelStore.getState().showMobileAgent();
  router.push(buildNewWorkspaceRoute(input));
}
