import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import MessageCircle from "lucide-react-native/icons/message-circle";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TerminalProfileIcon } from "@/components/terminal-profile-icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PluginIconView } from "@/plugins/icons";
import type { PluginNewWorkspaceLaunchTargetOption } from "@/plugins/new-workspace-items";
import { ICON_SIZE } from "@/styles/theme";
import {
  formatResolvedCommand,
  getTerminalProfileIcon,
  substitutePrompt,
} from "@getpaseo/protocol/terminal-profiles";
import type { TerminalProfile } from "@getpaseo/protocol/messages";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";
import type { Theme } from "@/styles/theme";
import {
  BLANK_TERMINAL_PROFILE_ID,
  CHAT_LAUNCH_TARGET,
  isBlankTerminalTarget,
  isPluginLaunchTarget,
  pluginLaunchTarget,
  resolveLaunchProfile,
  terminalLaunchTarget,
  type LaunchTarget,
} from "@/new-workspace-launch/target";
import {
  FieldTriggerContent,
  useFieldTriggerStyle,
  type FieldTriggerVariant,
} from "./field-trigger";

const ThemedMessageCircle = withUnistyles(MessageCircle);
const ThemedSquareTerminal = withUnistyles(SquareTerminal);
const ThemedPluginIconView = withUnistyles(PluginIconView);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const chatIcon = <ThemedMessageCircle size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const blankTerminalIcon = <ThemedSquareTerminal size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;

/** Owns its own leading icon and select callback so neither is rebuilt per render of the menu. */
function LaunchProfileMenuItem({
  profile,
  selected,
  onSelect,
}: {
  profile: TerminalProfile;
  selected: boolean;
  onSelect: (profileId: string) => void;
}): ReactElement {
  const handleSelect = useCallback(() => onSelect(profile.id), [onSelect, profile.id]);
  const leading = useMemo(
    () => <TerminalProfileIcon iconKey={getTerminalProfileIcon(profile)} />,
    [profile],
  );
  // What the profile runs before any prompt is typed, so the row says what it
  // actually launches rather than making you open settings to find out. Nested
  // in the label rather than passed as `description` so it sits inline right
  // after the name and truncates with it on one line.
  const commandPreview = useMemo(
    () => formatResolvedCommand(substitutePrompt(profile, "")),
    [profile],
  );
  return (
    <DropdownMenuItem
      testID={`new-workspace-launch-option-${profile.id}`}
      onSelect={handleSelect}
      selected={selected}
      leading={leading}
    >
      {profile.name} <Text style={styles.command}>{commandPreview}</Text>
    </DropdownMenuItem>
  );
}

function LaunchPluginMenuItem({
  option,
  selected,
  onSelect,
}: {
  option: PluginNewWorkspaceLaunchTargetOption;
  selected: boolean;
  onSelect: (pluginId: string, targetId: string) => void;
}): ReactElement {
  const handleSelect = useCallback(
    () => onSelect(option.pluginId, option.id),
    [onSelect, option.id, option.pluginId],
  );
  const leading = useMemo(
    () =>
      option.icon !== undefined ? (
        <ThemedPluginIconView icon={option.icon} size={ICON_SIZE.sm} uniProps={mutedColorMapping} />
      ) : (
        chatIcon
      ),
    [option.icon],
  );
  return (
    <DropdownMenuItem
      testID={`new-workspace-launch-option-plugin-${option.pluginId}-${option.id}`}
      onSelect={handleSelect}
      selected={selected}
      leading={leading}
      description={option.description}
    >
      {option.title}
    </DropdownMenuItem>
  );
}

export interface LaunchControlProps {
  serverId: string;
  target: LaunchTarget;
  onChange: (target: LaunchTarget) => void;
  profiles: readonly TerminalProfile[];
  pluginTargets?: readonly PluginNewWorkspaceLaunchTargetOption[];
  pluginDetail?: string | null;
  disabled?: boolean;
  variant: FieldTriggerVariant;
}

function TriggerIcon({
  target,
  profile,
  pluginTarget,
}: {
  target: LaunchTarget;
  profile: TerminalProfile | null;
  pluginTarget: PluginNewWorkspaceLaunchTargetOption | null;
}): ReactElement {
  if (target.kind === "chat") {
    return <ThemedMessageCircle size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
  }
  if (isPluginLaunchTarget(target)) {
    if (pluginTarget?.icon !== undefined) {
      return (
        <ThemedPluginIconView
          icon={pluginTarget.icon}
          size={ICON_SIZE.sm}
          uniProps={mutedColorMapping}
        />
      );
    }
    return <ThemedMessageCircle size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
  }
  if (profile) {
    return <TerminalProfileIcon iconKey={getTerminalProfileIcon(profile)} />;
  }
  return <ThemedSquareTerminal size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
}

/**
 * The form control choosing what New workspace submits to: the chat agent,
 * a plugin-contributed launch target, or a terminal.
 */
export function LaunchControl({
  serverId,
  target,
  onChange,
  profiles,
  pluginTargets = [],
  pluginDetail = null,
  disabled = false,
  variant,
}: LaunchControlProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  const selectedProfile = useMemo(() => resolveLaunchProfile(target, profiles), [target, profiles]);
  const selectedPluginTarget = useMemo(
    () =>
      isPluginLaunchTarget(target)
        ? (pluginTargets.find(
            (item) => item.pluginId === target.pluginId && item.id === target.targetId,
          ) ?? null)
        : null,
    [pluginTargets, target],
  );
  const triggerStyle = useFieldTriggerStyle(variant, disabled);
  const triggerIcon = useMemo(
    () => (
      <TriggerIcon target={target} profile={selectedProfile} pluginTarget={selectedPluginTarget} />
    ),
    [selectedPluginTarget, selectedProfile, target],
  );

  // A profile's own name and logo say nothing about where it runs: a row
  // reading "(openai logo) Codex" is indistinguishable from a chat Codex agent.
  // Leading with the noun fixes that, and de-emphasising the profile name keeps
  // "Terminal" the thing you read first.
  let triggerLabel: string;
  if (target.kind === "chat") {
    triggerLabel = t("newWorkspace.launch.chat");
  } else if (isPluginLaunchTarget(target)) {
    triggerLabel = selectedPluginTarget?.title ?? t("newWorkspace.launch.chat");
  } else {
    triggerLabel = t("newWorkspace.launch.terminal");
  }
  const triggerDetail = isPluginLaunchTarget(target)
    ? (pluginDetail ?? undefined)
    : selectedProfile?.name;

  const selectChat = useCallback(() => onChange(CHAT_LAUNCH_TARGET), [onChange]);
  const selectPluginTarget = useCallback(
    (pluginId: string, targetId: string) => onChange(pluginLaunchTarget(pluginId, targetId)),
    [onChange],
  );
  const selectBlankTerminal = useCallback(
    () => onChange(terminalLaunchTarget(BLANK_TERMINAL_PROFILE_ID)),
    [onChange],
  );
  const selectTerminalProfile = useCallback(
    (profileId: string) => onChange(terminalLaunchTarget(profileId)),
    [onChange],
  );
  const openProfileSettings = useCallback(() => {
    router.push(buildSettingsHostSectionRoute(serverId, "terminals"));
  }, [router, serverId]);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} compactMode="sheet">
      {/* MenuTrigger is not a forwardRef component and pins its own ref, so the
          tooltip anchors to a wrapping View instead. Suppressed while the menu
          is open so the two surfaces never overlap. */}
      <Tooltip delayDuration={300} enabledOnDesktop={!open && variant === "badge"}>
        <TooltipTrigger asChild>
          <View>
            <DropdownMenuTrigger
              testID="new-workspace-launch-trigger"
              disabled={disabled}
              style={triggerStyle}
              accessibilityRole="button"
              accessibilityLabel={t("newWorkspace.tooltips.launch")}
            >
              <FieldTriggerContent
                variant={variant}
                label={t("newWorkspace.launch.title")}
                icon={triggerIcon}
                value={triggerLabel}
                detail={triggerDetail}
              />
            </DropdownMenuTrigger>
          </View>
        </TooltipTrigger>
        <TooltipContent side="top" align="center" offset={8}>
          <Text style={styles.tooltipText}>{t("newWorkspace.tooltips.launch")}</Text>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        offset={8}
        width={260}
        sheetTitle={t("newWorkspace.launch.title")}
        testID="new-workspace-launch-menu"
      >
        {/* Chat leads with no label of its own: a group label over a single row
            is noise, and the sheet title already says what the menu is on
            compact. Terminal keeps its label because that grouping is what
            stops a profile named Codex reading as a chat Codex agent. */}
        <DropdownMenuItem
          testID="new-workspace-launch-option-chat"
          onSelect={selectChat}
          selected={target.kind === "chat"}
          leading={chatIcon}
        >
          {t("newWorkspace.launch.chat")}
        </DropdownMenuItem>
        {pluginTargets.map((option) => (
          <LaunchPluginMenuItem
            key={`${option.pluginId}:${option.id}`}
            option={option}
            selected={
              isPluginLaunchTarget(target) &&
              target.pluginId === option.pluginId &&
              target.targetId === option.id
            }
            onSelect={selectPluginTarget}
          />
        ))}
        <DropdownMenuLabel>{t("newWorkspace.launch.terminal")}</DropdownMenuLabel>
        <DropdownMenuItem
          testID="new-workspace-launch-option-blank"
          onSelect={selectBlankTerminal}
          selected={isBlankTerminalTarget(target)}
          leading={blankTerminalIcon}
        >
          {t("newWorkspace.launch.terminal")}
        </DropdownMenuItem>
        {profiles.map((profile) => (
          <LaunchProfileMenuItem
            key={profile.id}
            profile={profile}
            selected={selectedProfile?.id === profile.id}
            onSelect={selectTerminalProfile}
          />
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          testID="new-workspace-launch-manage-profiles"
          onSelect={openProfileSettings}
          muted
        >
          {t("newWorkspace.launch.manageProfiles")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  command: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
