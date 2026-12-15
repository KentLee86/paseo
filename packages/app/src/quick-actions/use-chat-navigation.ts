import { rememberVisit } from "./recent-store";
import { useEffect } from "react";
import { useActionHandler } from "@/actions";
import { getIsElectronMac } from "@/constants/platform";
import { useSessionStore } from "@/stores/session-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { createChatHistory, adjacentChatTab, type ChatVisit } from "./history";
import { chatActions } from "./model";

const history = createChatHistory();

function available({ serverId, agentId }: ChatVisit) {
  const session = useSessionStore.getState().sessions[serverId];
  const agent =
    session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
  return !!session && !agent?.archivedAt;
}

export function useChatNavigation({
  serverId,
  workspaceId,
  active,
  tabs,
  enabled,
  navigateToTabId,
}: {
  serverId: string;
  workspaceId: string;
  active: WorkspaceTabDescriptor | undefined | null;
  tabs: readonly WorkspaceTabDescriptor[];
  enabled: boolean;
  navigateToTabId: (id: string) => void;
}) {
  const agentId =
    active?.target.kind === "agent" ? active.target.agentId : null;
  const focused = getIsElectronMac() && enabled && !!agentId;
  useEffect(() => {
    if (focused && agentId) {
      const visit = { serverId, workspaceId, agentId };
      history.record(visit);
      rememberVisit(visit);
    }
  }, [focused, agentId, serverId, workspaceId]);

  useActionHandler(
    chatActions,
    ({ actionId }) => {
      if (!active) return { handled: false };
      const delta =
        actionId === chatActions[0] || actionId === chatActions[2] ? -1 : 1;
      if (actionId === chatActions[2] || actionId === chatActions[3]) {
        const tab = adjacentChatTab(tabs, active.tabId, delta);
        if (!tab) return { handled: false };
        navigateToTabId(tab);
        return;
      }
      const target = history.move(delta, available);
      if (!target) return { handled: false };
      const tab =
        target.serverId === serverId && target.workspaceId === workspaceId
          ? tabs.find(
              (item) =>
                item.target.kind === "agent" &&
                item.target.agentId === target.agentId
            )
          : null;
      if (tab) navigateToTabId(tab.tabId);
      else navigateToAgent({ ...target, asTab: true });
    },
    { enabled: focused }
  );
}
