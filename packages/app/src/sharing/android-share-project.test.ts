import { router } from "expo-router";
import { expect, it, vi } from "vitest";
import { usePanelStore } from "@/stores/panel-store";
import { openSharedProjectDraft } from "./android-share-project";

vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));

it.each(["agent-list", "file-explorer", "agent"] as const)(
  "reveals the selected project draft from %s",
  (target) => {
    const panels = usePanelStore.getState();
    if (target === "agent-list") panels.showMobileAgentList();
    if (target === "file-explorer") panels.showMobileFileExplorer();
    if (target === "agent") panels.showMobileAgent();
    vi.mocked(router.push).mockClear();
    openSharedProjectDraft({
      serverId: "host",
      sourceDirectory: "/projects/a",
      displayName: "A",
      projectId: "project",
      draftId: "shared",
    });
    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      "/new?serverId=host&dir=%2Fprojects%2Fa&name=A&projectId=project&draftId=shared",
    );
    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
  },
);
