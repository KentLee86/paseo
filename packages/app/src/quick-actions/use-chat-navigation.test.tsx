// @vitest-environment jsdom
import { render, cleanup } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import {
  createActionRegistry,
  createActionScopeStore,
  ActionRegistryProvider,
} from "@/actions";
import { useChatNavigation } from "./use-chat-navigation";
import { chatActions } from "./model";
import { navigateToAgent } from "@/utils/navigate-to-agent";

vi.mock("./recent-store", () => ({ rememberVisit: vi.fn() }));
vi.mock("@/constants/platform", () => ({ getIsElectronMac: () => true }));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: vi.fn() }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: {
        one: { agents: new Map(), agentDetails: new Map() },
        two: { agents: new Map(), agentDetails: new Map() },
      },
    }),
  },
}));
afterEach(cleanup);

it("uses the active workspace only and returns to a chat on the other host via its existing route", () => {
  const scopes = createActionScopeStore();
  const actions = createActionRegistry({ scopes });
  const reveal = vi.fn();
  function Pane({ serverId, active }: { serverId: string; active: boolean }) {
    const descriptor = {
      key: serverId,
      tabId: serverId,
      kind: "agent" as const,
      target: { kind: "agent" as const, agentId: "same" },
    };
    useChatNavigation({
      serverId,
      workspaceId: "ws",
      active: descriptor,
      tabs: [descriptor],
      enabled: active,
      navigateToTabId: reveal,
    });
    return null;
  }
  function App({ focus }: { focus: string }) {
    return (
      <ActionRegistryProvider scopes={scopes} actions={actions}>
        <Pane serverId="one" active={focus === "one"} />
        <Pane serverId="two" active={focus === "two"} />
      </ActionRegistryProvider>
    );
  }
  const { rerender } = render(<App focus="one" />);
  expect(actions.dispatch(chatActions[0])).toBe(false);
  rerender(<App focus="two" />);
  expect(actions.dispatch(chatActions[0])).toBe(true);
  expect(navigateToAgent).toHaveBeenLastCalledWith({
    serverId: "one",
    workspaceId: "ws",
    agentId: "same",
    asTab: true,
  });
  rerender(<App focus="one" />);
  expect(actions.dispatch(chatActions[1])).toBe(true);
  expect(navigateToAgent).toHaveBeenLastCalledWith({
    serverId: "two",
    workspaceId: "ws",
    agentId: "same",
    asTab: true,
  });
  expect(reveal).not.toHaveBeenCalled();
});
