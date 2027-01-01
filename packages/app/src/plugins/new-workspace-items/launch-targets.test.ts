import type { PluginMessage, PluginText } from "@getpaseo/plugin/client";
import { describe, expect, it } from "vitest";
import type { InstalledPlugin } from "../types";
import { resolvePluginLaunchTargetOptions } from "./index";

const msg = (key: string) => ({ key }) as unknown as PluginMessage;

function makePlugin(overrides: Partial<InstalledPlugin>): InstalledPlugin {
  return {
    id: "playbook-rooms",
    serverId: "host-a",
    locale: "ko",
    i18n: {
      resolve(text: PluginText) {
        return typeof text === "string" ? text : (text as unknown as { key: string }).key;
      },
    },
    newWorkspaceLaunchTargets: [],
    ...overrides,
  } as unknown as InstalledPlugin;
}

describe("resolvePluginLaunchTargetOptions (P071)", () => {
  it("returns matching host targets with resolved text and persist defaulting to false", () => {
    const installed: InstalledPlugin[] = [
      makePlugin({
        serverId: "host-a",
        newWorkspaceLaunchTargets: [
          {
            id: "playbook",
            title: msg("launch.playbook"),
            description: msg("launch.playbookDesc"),
            icon: "BookOpen",
            Component: () => null,
          },
          {
            id: "custom-persist",
            title: "고정 실행",
            persist: true,
            Component: () => null,
          },
        ],
      }),
      makePlugin({
        id: "other-host-plugin",
        serverId: "host-b",
        newWorkspaceLaunchTargets: [
          {
            id: "ignored",
            title: "다른 호스트",
            Component: () => null,
          },
        ],
      }),
      makePlugin({
        id: "empty-plugin",
        serverId: "host-a",
        newWorkspaceLaunchTargets: [],
      }),
    ];

    expect(resolvePluginLaunchTargetOptions(installed, "host-a")).toEqual([
      {
        pluginId: "playbook-rooms",
        id: "playbook",
        title: "launch.playbook",
        description: "launch.playbookDesc",
        icon: "BookOpen",
        persist: false,
      },
      {
        pluginId: "playbook-rooms",
        id: "custom-persist",
        title: "고정 실행",
        persist: true,
      },
    ]);
  });

  it("omits empty descriptions and icons when not specified", () => {
    const installed: InstalledPlugin[] = [
      makePlugin({
        newWorkspaceLaunchTargets: [
          {
            id: "minimal",
            title: "최소 항목",
            description: "",
            Component: () => null,
          },
        ],
      }),
    ];

    expect(resolvePluginLaunchTargetOptions(installed, "host-a")).toEqual([
      {
        pluginId: "playbook-rooms",
        id: "minimal",
        title: "최소 항목",
        persist: false,
      },
    ]);
  });
});
