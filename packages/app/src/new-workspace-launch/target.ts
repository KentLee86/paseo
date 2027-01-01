import type { TerminalProfile } from "@getpaseo/protocol/messages";
import type { LaunchTarget } from "@/create-agent-preferences/preferences";

export type { LaunchTarget };

export interface PluginLaunchTargetRef {
  readonly pluginId: string;
  readonly id: string;
}

// A blank terminal isn't a configured TerminalProfile, it's "no command", i.e.
// the daemon's default shell. It still needs a stable id to round-trip through
// FormPreferences (`launchTarget.profileId` is a required string) and to sit
// alongside real profiles in the picker.
export const BLANK_TERMINAL_PROFILE_ID = "blank";

export const CHAT_LAUNCH_TARGET: LaunchTarget = { kind: "chat" };

export function isBlankTerminalTarget(target: LaunchTarget): boolean {
  return target.kind === "terminal" && target.profileId === BLANK_TERMINAL_PROFILE_ID;
}

export function isPluginLaunchTarget(
  target: LaunchTarget,
): target is { kind: "plugin"; pluginId: string; targetId: string } {
  return target.kind === "plugin";
}

export function terminalLaunchTarget(profileId: string): LaunchTarget {
  return { kind: "terminal", profileId };
}

export function pluginLaunchTarget(pluginId: string, targetId: string): LaunchTarget {
  return { kind: "plugin", pluginId, targetId };
}

const TERMINAL_PREFIX = "terminal:";
const PLUGIN_PREFIX = "plugin:";

/** A launch target as one string, for a route parameter or a key. */
export function formatLaunchTarget(target: LaunchTarget): string {
  if (target.kind === "chat") return "chat";
  if (target.kind === "terminal") return `${TERMINAL_PREFIX}${target.profileId}`;
  return `${PLUGIN_PREFIX}${encodeURIComponent(target.pluginId)}:${encodeURIComponent(target.targetId)}`;
}

export function parseLaunchTarget(value: string | undefined): LaunchTarget | null {
  if (value === "chat") {
    return CHAT_LAUNCH_TARGET;
  }
  if (value?.startsWith(PLUGIN_PREFIX)) {
    const rest = value.slice(PLUGIN_PREFIX.length);
    const sep = rest.indexOf(":");
    if (sep <= 0 || sep === rest.length - 1) return null;
    try {
      const pluginId = decodeURIComponent(rest.slice(0, sep));
      const targetId = decodeURIComponent(rest.slice(sep + 1));
      if (!pluginId || !targetId) return null;
      return pluginLaunchTarget(pluginId, targetId);
    } catch {
      return null;
    }
  }
  const profileId = value?.startsWith(TERMINAL_PREFIX) ? value.slice(TERMINAL_PREFIX.length) : "";
  return profileId ? terminalLaunchTarget(profileId) : null;
}

/** The selected profile for a terminal target, or null for Chat, plugin targets, and blank terminals. */
export function resolveLaunchProfile(
  target: LaunchTarget,
  profiles: readonly TerminalProfile[],
): TerminalProfile | null {
  if (target.kind !== "terminal" || isBlankTerminalTarget(target)) {
    return null;
  }
  return profiles.find((profile) => profile.id === target.profileId) ?? null;
}

/**
 * Resolves a target against the currently available profiles and plugin launch
 * targets, falling back to Chat when it names one that no longer exists.
 */
export function resolveLaunchTarget(
  target: LaunchTarget | undefined,
  profiles: readonly TerminalProfile[],
  pluginTargets: readonly PluginLaunchTargetRef[] = [],
): LaunchTarget {
  if (!target || target.kind === "chat") {
    return CHAT_LAUNCH_TARGET;
  }
  if (target.kind === "plugin") {
    return pluginTargets.some(
      (item) => item.pluginId === target.pluginId && item.id === target.targetId,
    )
      ? target
      : CHAT_LAUNCH_TARGET;
  }
  if (isBlankTerminalTarget(target)) {
    return target;
  }
  return resolveLaunchProfile(target, profiles) ? target : CHAT_LAUNCH_TARGET;
}
