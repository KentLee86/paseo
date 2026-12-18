import type { TFunction } from "i18next";
import { buildStatusGroups } from "@/hooks/sidebar-status-view-model";
import { sortUngroupedWorkspaces } from "@/hooks/sidebar-ungrouped-view-model";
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
import { resolveUngroupedSortForHosts, type SidebarSort } from "./sidebar-sort";

const UNGROUPED_GROUP_KEY = "all";
const EMPTY_WORKSPACE_GROUPS: SidebarWorkspaceGroup[] = [];

export interface SidebarStructuralProjection {
  pinnedGroups: PinnedSidebarGroups;
  projectIconTargets: SidebarProjectIconTarget[];
}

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
  workspaceSort: SidebarSort;
  /** False when a host predates the Created and Last prompt times. */
  workspaceSortSupported: boolean;
  pinnedCollapsed: boolean;
  /** The Workspaces section is folded to its header, so none of its rows are reachable. */
  workspacesCollapsed: boolean;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  t: TFunction;
}

export function buildSidebarStructuralProjection(input: {
  projects: SidebarProjectEntry[];
  pinnedKeys: PinnedSidebarKeys;
  pinnedWorkspaceOrder: string[];
  groupMode?: SidebarGroupMode;
  manualWorkspaceOrder?: boolean;
  workspaceEntriesByKey?: ReadonlyMap<string, SidebarWorkspaceEntry>;
  pendingWorkspaceOrderRanks?: ReadonlyMap<string, PendingWorkspaceOrderRank>;
  pendingProjectPinRanks?: ReadonlyMap<string, PendingProjectPinRank>;
}): SidebarStructuralProjection {
  const pinnedGroups = splitPinnedSidebarGroups({
    projects: input.projects,
    keys: input.pinnedKeys,
    pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
  });
  if (input.groupMode === "project" && input.workspaceEntriesByKey) {
    const entriesByKey = input.workspaceEntriesByKey;
    const pendingOrder = input.pendingWorkspaceOrderRanks;
    const pendingPins = input.pendingProjectPinRanks;
    const hasPendingOrder = Boolean(pendingOrder && pendingOrder.size > 0);
    pinnedGroups.unpinnedProjects = pinnedGroups.unpinnedProjects.map((project) => {
      const pinned: SidebarProjectEntry["workspaces"] = [];
      const rest: SidebarProjectEntry["workspaces"] = [];
      for (const workspace of project.workspaces) {
        const target = entriesByKey.get(workspace.workspaceKey)?.projectPinned ? pinned : rest;
        target.push(workspace);
      }
      pinned.sort((left, right) =>
        compareProjectPinOrder(
          {
            workspaceKey: left.workspaceKey,
            rank:
              pendingPins?.get(left.workspaceKey)?.rank ??
              entriesByKey.get(left.workspaceKey)?.projectPinRank,
          },
          {
            workspaceKey: right.workspaceKey,
            rank:
              pendingPins?.get(right.workspaceKey)?.rank ??
              entriesByKey.get(right.workspaceKey)?.projectPinRank,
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
            return entriesByKey.get(key)?.workspaceOrderRank;
          })
        : rest;
      if (pinned.length === 0 && ordered === rest) return project;
      return { ...project, projectPinnedCount: pinned.length, workspaces: pinned.concat(ordered) };
    });
  }
  return {
    pinnedGroups,
    projectIconTargets: resolveSidebarProjectIconTargets(input.projects),
  };
}

export function buildSidebarWorkspaceGroups(input: {
  groupMode: SidebarGroupMode;
  pinnedKeys: PinnedSidebarKeys;
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: Map<string, string>;
  workspaceSort: SidebarSort;
  workspaceSortSupported: boolean;
  t: TFunction;
}): SidebarWorkspaceGroup[] {
  if (input.groupMode === "project") {
    return EMPTY_WORKSPACE_GROUPS;
  }
  const pinnedWorkspaceKeys = new Set(input.pinnedKeys.pinnedWorkspaceKeys);
  const unpinnedWorkspaces = Array.from(input.workspaceEntriesByKey.values()).filter(
    (workspace) => !pinnedWorkspaceKeys.has(workspace.workspaceKey),
  );
  // One switch decides both what the list groups by and what the keyboard shortcuts walk, so the
  // two cannot disagree and a new grouping mode is a compile error here rather than a silent
  // fall-through to the project rows.
  return buildWorkspaceGroups(input, unpinnedWorkspaces);
}

export function buildSidebarShortcutModel(input: {
  groupMode: SidebarGroupMode;
  pinnedGroups: PinnedSidebarGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  pinnedCollapsed: boolean;
  workspacesCollapsed: boolean;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
}): SidebarShortcutModel {
  const sections: SidebarShortcutSection[] = [];
  if (!input.pinnedCollapsed) {
    sections.push({ workspaces: input.pinnedGroups.pinnedChats });
  }
  // Nothing under a folded Workspaces header is on screen to walk to.
  if (!input.workspacesCollapsed) {
    sections.push(...workspaceSections(input, input.pinnedGroups, input.workspaceGroups));
  }
  return buildSidebarShortcutSections({ sections });
}

export function buildSidebarProjection(input: SidebarProjectionInput): SidebarProjection {
  const structural = buildSidebarStructuralProjection({
    projects: input.projects,
    pinnedKeys: input.pinnedKeys,
    pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
    groupMode: input.groupMode,
    manualWorkspaceOrder: input.manualWorkspaceOrder,
    workspaceEntriesByKey: input.workspaceEntriesByKey,
    pendingWorkspaceOrderRanks: input.pendingWorkspaceOrderRanks,
    pendingProjectPinRanks: input.pendingProjectPinRanks,
  });
  const workspaceGroups = buildSidebarWorkspaceGroups(input);
  const shortcutModel = buildSidebarShortcutModel({
    groupMode: input.groupMode,
    pinnedGroups: structural.pinnedGroups,
    workspaceGroups,
    pinnedCollapsed: input.pinnedCollapsed,
    workspacesCollapsed: input.workspacesCollapsed,
    collapsedProjectKeys: input.collapsedProjectKeys,
    collapsedWorkspaceGroupKeys: input.collapsedWorkspaceGroupKeys,
  });

  return {
    pinnedGroups: structural.pinnedGroups,
    workspaceGroups,
    projectIconTargets: structural.projectIconTargets,
    shortcutModel,
  };
}

function workspaceSections(
  input: {
    groupMode: SidebarGroupMode;
    collapsedProjectKeys: ReadonlySet<string>;
    collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  },
  pinnedGroups: PinnedSidebarGroups,
  workspaceGroups: SidebarWorkspaceGroup[],
): SidebarShortcutSection[] {
  if (input.groupMode === "project") {
    return pinnedGroups.unpinnedProjects.map((project) => ({
      workspaces: project.workspaces,
      collapsed: input.collapsedProjectKeys.has(project.viewKey),
    }));
  }
  return workspaceGroups.map((group) => ({
    workspaces: group.rows,
    // A headerless group has no control to collapse it.
    collapsed: group.leading !== null && input.collapsedWorkspaceGroupKeys.has(group.key),
  }));
}

/**
 * Project mode keeps its project headers and groups nothing; status mode groups the rows; no
 * grouping puts every row in one group that has no header.
 */
function buildWorkspaceGroups(
  input: {
    groupMode: SidebarGroupMode;
    projectNamesByViewKey: Map<string, string>;
    workspaceSort: SidebarSort;
    workspaceSortSupported: boolean;
    t: TFunction;
  },
  unpinnedWorkspaces: SidebarWorkspaceEntry[],
): SidebarWorkspaceGroup[] {
  switch (input.groupMode) {
    case "project":
      return EMPTY_WORKSPACE_GROUPS;
    case "status":
      return statusWorkspaceGroups(
        buildStatusGroups(unpinnedWorkspaces, input.projectNamesByViewKey, input.t),
      );
    case "none":
      return unpinnedWorkspaces.length === 0
        ? EMPTY_WORKSPACE_GROUPS
        : [
            {
              key: UNGROUPED_GROUP_KEY,
              label: "",
              rows: sortUngroupedWorkspaces(
                unpinnedWorkspaces,
                resolveUngroupedSortForHosts(input.workspaceSort, input.workspaceSortSupported),
                input.projectNamesByViewKey,
              ),
              leading: null,
            },
          ];
  }
}
