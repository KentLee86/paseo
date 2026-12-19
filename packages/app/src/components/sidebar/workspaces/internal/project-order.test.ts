// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { usePendingWorkspaceOrderStore } from "../../workspace-order-sync";
import { WORKSPACE_MANUAL_ORDER_RANK_KEY } from "../../workspace-manual-order";
import { PROJECT_WORKSPACE_PIN_RANK_KEY } from "../../project-workspace-pin";
import { useProjectOrder } from "./project-order";
import type { SidebarSection } from "./types";

const api = vi.hoisted(() => ({ write: vi.fn(), merge: vi.fn(), error: vi.fn() }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: api.error }) }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => ({
      getLastServerInfoMessage: () => ({ features: { entityMetadata: true } }),
      setWorkspaceMetadata: api.write,
    }),
  }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: { host: { workspaces: new Map(["a", "b", "c"].map((id) => [id, { id }])) } },
      mergeWorkspaces: api.merge,
    }),
  },
}));
vi.mock("./model-provider", () => ({
  useSidebarModelStores: () => ({
    displayStore: {
      getSnapshot: () => ({
        allProjects: [
          {
            viewKey: "view",
            hosts: [{ serverId: "host", projectId: "project" }],
            workspaces: ["a", "b", "c"].map((id) => ({
              serverId: "host",
              workspaceId: id,
              workspaceKey: "host:" + id,
            })),
          },
        ],
      }),
    },
    entriesStore: {
      getSnapshot: () =>
        new Map(
          ["a", "b", "c"].map((id, i) => [
            "host:" + id,
            { workspaceOrderRank: (i + 1) * 1024, projectPinRank: (i + 1) * 1024 },
          ]),
        ),
    },
  }),
}));

const rows = ["host:a", "host:b", "host:c"].map((key) => ({
  key,
  project: null,
  hostBadge: null,
  canPin: true,
}));
const section: SidebarSection = {
  key: "project:view",
  orderKey: "view",
  expandKey: "view",
  header: null,
  layout: "group",
  body: [],
  rows: {
    kind: "all",
    items: rows,
    order: { kind: "workspaces", viewKey: "view" },
    listTestID: "rows",
  },
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  useSidebarOrderStore.setState({ workspaceOrderByProject: {} });
  usePendingWorkspaceOrderStore.getState().reset();
});

it("sends only the dragged host row, masks its rank until confirmation and merges the reply", async () => {
  const pending = Promise.withResolvers<Record<string, unknown>>();
  api.write.mockReturnValue(pending.promise);
  const { result } = renderHook(() => useProjectOrder(section));
  const next = ["host:a", "host:c", "host:b"];
  act(() => result.current.drag(next, "host:c"));
  const metadata = { [WORKSPACE_MANUAL_ORDER_RANK_KEY]: { projectId: "project", rank: 1536 } };
  expect(api.write).toHaveBeenCalledExactlyOnceWith("c", metadata);
  expect(usePendingWorkspaceOrderStore.getState().workspaceOrderRanks.get("host:c")?.rank).toBe(
    1536,
  );
  expect(useSidebarOrderStore.getState().getWorkspaceOrder("view")).toEqual(next);
  await act(async () => pending.resolve(metadata));
  expect(api.merge).toHaveBeenCalledWith("host", [{ id: "c", metadata }]);
  expect(usePendingWorkspaceOrderStore.getState().workspaceOrderRanks.size).toBe(0);
});

it("uses a distinct pin rank and ignores a stale drop containing a missing row", async () => {
  api.write.mockResolvedValue({});
  const { result } = renderHook(() =>
    useProjectOrder({ ...section, projectPins: rows, rows: null }),
  );
  await act(async () => result.current.pinDrag(["host:a", "host:c", "host:missing"], "host:c"));
  expect(api.write).not.toHaveBeenCalled();
  await act(async () => result.current.pinDrag(["host:a", "host:c", "host:b"], "host:c"));
  expect(api.write).toHaveBeenCalledExactlyOnceWith("c", {
    [PROJECT_WORKSPACE_PIN_RANK_KEY]: 1536,
  });
});
