import type { TFunction } from "i18next";
import { buildStatusGroups } from "@/hooks/sidebar-status-view-model";
import {
  splitPinnedSidebarGroups,
  type PinnedSidebarGroups,
  type PinnedSidebarKeys,
} from "@/hooks/use-sidebar-pins";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
} from "@/hooks/use-sidebar-workspaces-list";
import type { SidebarGroupMode } from "@/stores/sidebar-view-store";
import {
  resolveSidebarProjectIconTargets,
  type SidebarProjectIconTarget,
} from "@/utils/sidebar-project-row-model";
import {
  buildSidebarShortcutSections,
  type SidebarShortcutModel,
  type SidebarShortcutSection,
} from "@/utils/sidebar-shortcuts";
import { applySharedWorkspaceOrder } from "./workspace-manual-order";
import { compareProjectPinOrder } from "./project-workspace-pin";
import type { PendingProjectPinRank, PendingWorkspaceOrderRank } from "./workspace-order-sync";
import { statusWorkspaceGroups, type SidebarWorkspaceGroup } from "./sidebar-labels";

export interface SidebarProjection {
  pinnedGroups: PinnedSidebarGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  /**
   * The project icons this projection needs fetched, keyed by `projectViewKey` — one per project,
   * whatever the mode groups by. It sits here rather than beside `useProjectIcons` in the list
   * because it is the same `projects` the rows above are projected from: a mode that renders a
   * row can only ever ask for an icon this list already covers. It used to be derived in the
   * list, under a `groupMode === "status"` gate written when status was the only mode that put
   * icons on rows.
   */
  projectIconTargets: SidebarProjectIconTarget[];
  shortcutModel: SidebarShortcutModel;
}

export interface SidebarProjectionInput {
  projects: SidebarProjectEntry[];
  pinnedKeys: PinnedSidebarKeys;
  pinnedWorkspaceOrder: string[];
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: Map<string, string>;
  groupMode: SidebarGroupMode;
  manualWorkspaceOrder?: boolean;
  pendingWorkspaceOrderRanks?: ReadonlyMap<string, PendingWorkspaceOrderRank>;
  pendingProjectPinRanks?: ReadonlyMap<string, PendingProjectPinRank>;
  pinnedCollapsed: boolean;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  t: TFunction;
}

export function buildSidebarProjection(input: SidebarProjectionInput): SidebarProjection {
  const pinnedGroups = splitPinnedSidebarGroups({
    projects: input.projects,
    keys: input.pinnedKeys,
    pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
  });
  if (input.groupMode === "project") {
    const pendingOrder = input.pendingWorkspaceOrderRanks;
    const pendingPins = input.pendingProjectPinRanks;
    const hasPendingOrder = Boolean(pendingOrder && pendingOrder.size > 0);
    pinnedGroups.unpinnedProjects = pinnedGroups.unpinnedProjects.map((project) => {
      const pinned: SidebarProjectEntry["workspaces"] = [];
      const rest: SidebarProjectEntry["workspaces"] = [];
      for (const workspace of project.workspaces) {
        const target = input.workspaceEntriesByKey.get(workspace.workspaceKey)?.projectPinned
          ? pinned
          : rest;
        target.push(workspace);
      }
      pinned.sort((left, right) =>
        compareProjectPinOrder(
          {
            workspaceKey: left.workspaceKey,
            rank:
              pendingPins?.get(left.workspaceKey)?.rank ??
              input.workspaceEntriesByKey.get(left.workspaceKey)?.projectPinRank,
          },
          {
            workspaceKey: right.workspaceKey,
            rank:
              pendingPins?.get(right.workspaceKey)?.rank ??
              input.workspaceEntriesByKey.get(right.workspaceKey)?.projectPinRank,
          },
        ),
      );
      const hostProjectIds = hasPendingOrder
        ? new Map(project.hosts.map((host) => [host.serverId, host.projectId]))
        : null;
      const serverByWorkspaceKey = hasPendingOrder
        ? new Map(rest.map((workspace) => [workspace.workspaceKey, workspace.serverId]))
        : null;
      const ordered = input.manualWorkspaceOrder
        ? applySharedWorkspaceOrder(rest, (key) => {
            if (hasPendingOrder && hostProjectIds && serverByWorkspaceKey) {
              const pending = pendingOrder!.get(key);
              const serverId = pending ? serverByWorkspaceKey.get(key) : undefined;
              if (
                pending &&
                serverId !== undefined &&
                hostProjectIds.get(serverId) === pending.projectId
              ) {
                return pending.rank;
              }
            }
            return input.workspaceEntriesByKey.get(key)?.workspaceOrderRank;
          })
        : rest;
      if (pinned.length === 0 && ordered === rest) return project;
      return { ...project, projectPinnedCount: pinned.length, workspaces: pinned.concat(ordered) };
    });
  }
  const pinnedWorkspaceKeys = new Set(input.pinnedKeys.pinnedWorkspaceKeys);
  const unpinnedWorkspaces = Array.from(input.workspaceEntriesByKey.values()).filter(
    (workspace) => !pinnedWorkspaceKeys.has(workspace.workspaceKey),
  );
  // One switch decides both what the list groups by and what the keyboard shortcuts walk, so the
  // two cannot disagree and a new grouping mode is a compile error here rather than a silent
  // fall-through to the project rows.
  const workspaceGroups = buildWorkspaceGroups(input, unpinnedWorkspaces);

  const sections: SidebarShortcutSection[] = [];
  if (!input.pinnedCollapsed) {
    sections.push({ workspaces: pinnedGroups.pinnedChats });
  }
  if (input.groupMode === "project") {
    sections.push(
      ...pinnedGroups.unpinnedProjects.map((project) => ({
        workspaces: project.workspaces,
        collapsed: input.collapsedProjectKeys.has(project.viewKey),
      })),
    );
  } else {
    sections.push(
      ...workspaceGroups.map((group) => ({
        workspaces: group.rows,
        collapsed: input.collapsedWorkspaceGroupKeys.has(group.key),
      })),
    );
  }

  return {
    pinnedGroups,
    workspaceGroups,
    projectIconTargets: resolveSidebarProjectIconTargets(input.projects),
    shortcutModel: buildSidebarShortcutSections({ sections }),
  };
}

/** Project mode keeps its project headers and groups nothing; status mode groups the rows. */
function buildWorkspaceGroups(
  input: SidebarProjectionInput,
  unpinnedWorkspaces: SidebarWorkspaceEntry[],
): SidebarWorkspaceGroup[] {
  switch (input.groupMode) {
    case "project":
      return [];
    case "status":
      return statusWorkspaceGroups(
        buildStatusGroups(unpinnedWorkspaces, input.projectNamesByViewKey, input.t),
      );
  }
}
