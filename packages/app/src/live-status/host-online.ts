import type { HostRuntimeSnapshot } from "@/runtime/host-runtime";

export type HostLiveFields = Pick<
  HostRuntimeSnapshot,
  "connectionStatus" | "hasEverLoadedAgentDirectory" | "agentDirectoryStatus"
>;

/**
 * Whether the status snapshot may call this host online. A socket that is up before the host's
 * agent list has arrived would make an empty snapshot look live and complete, so the host counts
 * only once its agents have loaded over a connection. A refresh of a list it already has
 * ("revalidating") keeps counting.
 */
export function isHostLiveForSnapshot(snapshot: HostLiveFields | null): boolean {
  if (snapshot?.connectionStatus !== "online") return false;
  return (
    snapshot.hasEverLoadedAgentDirectory && snapshot.agentDirectoryStatus !== "initial_loading"
  );
}
