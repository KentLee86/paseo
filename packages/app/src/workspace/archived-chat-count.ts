import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

export async function countArchivedWorkspaceChats(
  client: Pick<DaemonClient, "fetchAgentHistory">,
  workspaceId: string,
  projectKey: string | undefined,
  signal: AbortSignal,
): Promise<number | null> {
  const archived = new Set<string>();
  const workspace = normalizeWorkspaceOpaqueId(workspaceId);
  const visited = new Set<string>();
  let cursor: string | undefined;

  do {
    if (signal.aborted) return null;
    const { entries, pageInfo } = await client.fetchAgentHistory({
      filter: { includeArchived: true, ...(projectKey && { projectKeys: [projectKey] }) },
      page: { limit: 200, cursor },
    });
    if (signal.aborted) return null;

    for (const { agent } of entries) {
      if (agent.archivedAt && normalizeWorkspaceOpaqueId(agent.workspaceId) === workspace) {
        archived.add(agent.id);
      }
    }
    if (!pageInfo.hasMore) return archived.size;
    if (!pageInfo.nextCursor || visited.has(pageInfo.nextCursor)) {
      throw new Error("Archived chat count pagination did not advance.");
    }
    cursor = pageInfo.nextCursor;
    visited.add(cursor);
  } while (cursor);

  return archived.size;
}
