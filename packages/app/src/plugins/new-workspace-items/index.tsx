import { Fragment, useMemo } from "react";
import type {
  PluginHostProps,
  PluginIcon,
  PluginNewWorkspaceLaunchTargetContribution,
  PluginText,
} from "@getpaseo/plugin/client";
import { PluginNewWorkspaceProvider } from "@getpaseo/plugin/client/host";
import { withUnistyles } from "react-native-unistyles";
import {
  ComposerControlLockProvider,
  ComposerControlSurfaceProvider,
} from "@/composer/agent-controls/composer-control";
import {
  isPluginLaunchTarget,
  type LaunchTarget,
  type PluginLaunchTargetRef,
} from "@/new-workspace-launch/target";
import type { PickerItem } from "@/screens/new-workspace-picker-item";
import {
  useNewWorkspaceSetupState,
  type NewWorkspaceSetup,
} from "@/screens/new-workspace/setup-model";
import { PluginItemList, pluginThemeMapping, usePluginItemHost } from "../item-host";
import { PluginEnvironmentProvider } from "../popover";
import { useInstalledPlugins } from "../registry";
import { SurfaceErrorBoundary } from "../surface-error-boundary";
import type { InstalledPlugin } from "../types";
import { toPluginNewWorkspace } from "./model";

/** What the screen derives and the items read; the rest is in the setup model. */
export interface NewWorkspaceItemsScreen {
  project: { id: string; name: string } | null;
  isolation: "local" | "worktree";
  baseItem: PickerItem | null;
  locked: boolean;
}

export interface PluginNewWorkspaceLaunchTargetOption extends PluginLaunchTargetRef {
  readonly title: string;
  readonly icon?: PluginIcon;
  readonly description?: string;
  readonly persist: boolean;
}

export function resolvePluginLaunchTargetOptions(
  installed: readonly InstalledPlugin[],
  serverId: string,
): PluginNewWorkspaceLaunchTargetOption[] {
  const options: PluginNewWorkspaceLaunchTargetOption[] = [];
  for (const plugin of installed) {
    if (plugin.serverId !== serverId || plugin.newWorkspaceLaunchTargets.length === 0) continue;
    for (const target of plugin.newWorkspaceLaunchTargets) {
      const title = plugin.i18n.resolve(target.title, plugin.locale);
      const description =
        target.description !== undefined
          ? plugin.i18n.resolve(target.description, plugin.locale)
          : undefined;
      options.push({
        pluginId: plugin.id,
        id: target.id,
        title,
        ...(target.icon !== undefined ? { icon: target.icon } : {}),
        ...(description ? { description } : {}),
        persist: target.persist === true,
      });
    }
  }
  return options;
}

export function usePluginNewWorkspaceLaunchTargets(
  serverId: string,
): PluginNewWorkspaceLaunchTargetOption[] {
  const installed = useInstalledPlugins();
  return useMemo(
    () => resolvePluginLaunchTargetOptions(installed, serverId),
    [installed, serverId],
  );
}

function useServerPlugins(serverId: string): InstalledPlugin[] {
  const installed = useInstalledPlugins();
  return useMemo(
    () =>
      installed.filter(
        (plugin) => plugin.serverId === serverId && plugin.newWorkspaceItems.length > 0,
      ),
    [installed, serverId],
  );
}

/**
 * The selected host's plugin items on the New workspace screen, drawn as setup fields. They read
 * the screen's choices and command them through the setup model. Items are mounted for one
 * project on one host: a change of either remounts them, so nothing an item fetched or chose for
 * the previous target stays on screen, and an item that sets up on mount sets up for the new one.
 */
export function PluginNewWorkspaceItems({
  serverId,
  screen,
  setup,
}: {
  serverId: string;
  screen: NewWorkspaceItemsScreen;
  setup: NewWorkspaceSetup;
}) {
  const plugins = useServerPlugins(serverId);
  return (
    <ComposerControlSurfaceProvider value="field">
      <ComposerControlLockProvider value={screen.locked}>
        <Fragment key={`${serverId}\n${screen.project?.id ?? ""}`}>
          {plugins.map((plugin) => (
            <ThemedPluginNewWorkspaceItems
              key={plugin.id}
              plugin={plugin}
              serverId={serverId}
              screen={screen}
              setup={setup}
              uniProps={pluginThemeMapping}
            />
          ))}
        </Fragment>
      </ComposerControlLockProvider>
    </ComposerControlSurfaceProvider>
  );
}

function PluginNewWorkspaceItemsHost({
  plugin,
  theme,
  serverId,
  screen,
  setup,
}: {
  plugin: InstalledPlugin;
  serverId: string;
  theme: PluginHostProps["theme"];
  screen: NewWorkspaceItemsScreen;
  setup: NewWorkspaceSetup;
}) {
  const { environment, props } = usePluginItemHost(plugin, theme);
  const { branch, metadata } = useNewWorkspaceSetupState(setup);
  const projectId = screen.project?.id ?? null;
  const commands = useMemo(
    () => setup.commandsFor({ serverId, projectId }),
    [setup, serverId, projectId],
  );
  const newWorkspace = useMemo(
    () =>
      toPluginNewWorkspace({
        host: props.host,
        view: { ...screen, branch, metadata },
        commands,
      }),
    [branch, metadata, props.host, screen, commands],
  );
  return (
    <PluginEnvironmentProvider environment={environment}>
      <PluginNewWorkspaceProvider newWorkspace={newWorkspace}>
        <PluginItemList plugin={plugin} items={plugin.newWorkspaceItems} props={props} />
      </PluginNewWorkspaceProvider>
    </PluginEnvironmentProvider>
  );
}

const ThemedPluginNewWorkspaceItems = withUnistyles(PluginNewWorkspaceItemsHost);

/**
 * Renders the active plugin-provided New workspace launch target configuration panel.
 * Remounts when host, project, plugin, or target ID changes so stale selections never leak.
 */
export function PluginNewWorkspaceLaunchTargetSlot({
  serverId,
  target,
  screen,
  setup,
  onDetailChange,
}: {
  serverId: string;
  target: LaunchTarget;
  screen: NewWorkspaceItemsScreen;
  setup: NewWorkspaceSetup;
  onDetailChange: (detail: string | null) => void;
}) {
  const installed = useInstalledPlugins();
  if (!isPluginLaunchTarget(target)) return null;
  const plugin = installed.find(
    (item) => item.serverId === serverId && item.id === target.pluginId,
  );
  const contribution = plugin?.newWorkspaceLaunchTargets.find(
    (item) => item.id === target.targetId,
  );
  if (!plugin || !contribution) return null;

  return (
    <ComposerControlSurfaceProvider value="field">
      <ComposerControlLockProvider value={screen.locked}>
        <ThemedPluginLaunchTargetHost
          key={`${serverId}\n${screen.project?.id ?? ""}\n${target.pluginId}\n${target.targetId}`}
          plugin={plugin}
          contribution={contribution}
          serverId={serverId}
          screen={screen}
          setup={setup}
          onDetailChange={onDetailChange}
          uniProps={pluginThemeMapping}
        />
      </ComposerControlLockProvider>
    </ComposerControlSurfaceProvider>
  );
}

function PluginLaunchTargetHost({
  plugin,
  contribution,
  theme,
  serverId,
  screen,
  setup,
  onDetailChange,
}: {
  plugin: InstalledPlugin;
  contribution: PluginNewWorkspaceLaunchTargetContribution<PluginText>;
  theme: PluginHostProps["theme"];
  serverId: string;
  screen: NewWorkspaceItemsScreen;
  setup: NewWorkspaceSetup;
  onDetailChange: (detail: string | null) => void;
}) {
  const { environment, props } = usePluginItemHost(plugin, theme);
  const { branch, metadata } = useNewWorkspaceSetupState(setup);
  const projectId = screen.project?.id ?? null;
  const commands = useMemo(
    () => setup.commandsFor({ serverId, projectId }),
    [setup, serverId, projectId],
  );
  const newWorkspace = useMemo(
    () =>
      toPluginNewWorkspace({
        host: props.host,
        view: { ...screen, branch, metadata },
        commands,
      }),
    [branch, metadata, props.host, screen, commands],
  );
  const Component = contribution.Component;
  return (
    <PluginEnvironmentProvider environment={environment}>
      <PluginNewWorkspaceProvider newWorkspace={newWorkspace}>
        <SurfaceErrorBoundary installation={plugin} Surface={Component}>
          <Component {...props} setDetail={onDetailChange} />
        </SurfaceErrorBoundary>
      </PluginNewWorkspaceProvider>
    </PluginEnvironmentProvider>
  );
}

const ThemedPluginLaunchTargetHost = withUnistyles(PluginLaunchTargetHost);
