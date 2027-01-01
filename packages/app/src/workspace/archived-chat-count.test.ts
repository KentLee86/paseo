import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { expect, it, vi } from "vitest";
import { countArchivedWorkspaceChats } from "./archived-chat-count";

function entry(id: string, workspaceId: string, archivedAt?: string) {
  return { agent: { id, workspaceId, archivedAt } };
}

it("counts archived chats in the exact workspace across multiple pages", async () => {
  const first = {
    entries: [
      entry("archived", "same", "2026-12-11"),
      entry("active", "same"),
      entry("another-workspace", "other", "2026-12-11"),
    ],
    pageInfo: { hasMore: true, nextCursor: "page-2" },
  };
  const last = {
    entries: [entry("archived", "same", "2026-12-11"), entry("second", "same", "2026-12-11")],
    pageInfo: { hasMore: false, nextCursor: null },
  };
  const fetchAgentHistory = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  await expect(
    countArchivedWorkspaceChats(
      { fetchAgentHistory },
      "same",
      "project",
      new AbortController().signal,
    ),
  ).resolves.toBe(2);
  expect(fetchAgentHistory).toHaveBeenCalledTimes(2);
  expect(fetchAgentHistory).toHaveBeenLastCalledWith({
    filter: { includeArchived: true, projectKeys: ["project"] },
    page: { limit: 200, cursor: "page-2" },
  });
});

it("does not show a partial count when paging fails", async () => {
  const fetchAgentHistory = vi
    .fn<DaemonClient["fetchAgentHistory"]>()
    .mockRejectedValue(new Error("offline"));
  await expect(
    countArchivedWorkspaceChats(
      { fetchAgentHistory },
      "same",
      undefined,
      new AbortController().signal,
    ),
  ).rejects.toThrow("offline");
});
