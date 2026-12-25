import type { LiveStatusNative } from "../../modules/paseo-live-status";
import { PUSH_CONFIG_METHOD, PUSH_CONFIG_PLUGIN_ID, PushConfigSchema } from "./push/push-config";

// Asks each host's publisher plugin for the ntfy topic to read while the screen is off, and hands
// the answer to native (rollout plan 2.5). The read token goes straight to native: nothing here
// stores it, and no log line carries it.

export interface PushConfigClient {
  invokePluginRpc(pluginId: string, method: string, input: unknown): Promise<unknown>;
}

export interface PushConfigSyncDeps {
  listHosts(): readonly { serverId: string }[];
  isOnline(serverId: string): boolean;
  /** Fires on connection and host list changes. */
  subscribe(listener: () => void): () => void;
  getClient(serverId: string): PushConfigClient | null;
  native: Pick<LiveStatusNative, "getPushConfig" | "setPushConfig">;
  log(event: Record<string, unknown>): void;
}

export interface PushConfigSync {
  dispose(): void;
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

export function createPushConfigSync(deps: PushConfigSyncDeps): PushConfigSync {
  const online = new Map<string, boolean>();
  let disposed = false;

  function apply(serverId: string, raw: unknown): void {
    const parsed = PushConfigSchema.safeParse(raw);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "(reply)");
      deps.log({ ev: "push-config-invalid", serverId, fields });
      return;
    }
    const config = parsed.data;
    const current = deps.native.getPushConfig();
    // One config per phone: the first host to hand one out owns it until the user clears it.
    if (current && current.source !== "" && current.source !== serverId) {
      deps.log({ ev: "push-config-other-source", serverId, source: current.source });
      return;
    }
    if (current?.source === serverId && current.rev === config.rev) return;
    const error = deps.native.setPushConfig({
      url: config.url,
      topic: config.topic,
      token: config.token,
      keepaliveMs: config.keepaliveMs,
      source: serverId,
      rev: config.rev,
    });
    deps.log({
      ev: error ? "push-config-rejected" : "push-config-applied",
      serverId,
      rev: config.rev,
      ...(error ? { error } : {}),
    });
  }

  // Once per online transition: a host without the plugin, or without its settings, is asked
  // again only after it reconnects.
  function ask(serverId: string): void {
    const client = deps.getClient(serverId);
    if (!client) return;
    void client.invokePluginRpc(PUSH_CONFIG_PLUGIN_ID, PUSH_CONFIG_METHOD, null).then(
      (raw) => {
        if (!disposed) apply(serverId, raw);
        return undefined;
      },
      (error: unknown) => {
        if (!disposed) deps.log({ ev: "push-config-error", serverId, error: messageOf(error) });
      },
    );
  }

  function check(): void {
    if (disposed) return;
    const seen = new Set<string>();
    for (const { serverId } of deps.listHosts()) {
      seen.add(serverId);
      const now = deps.isOnline(serverId);
      const was = online.get(serverId) ?? false;
      online.set(serverId, now);
      if (now && !was) ask(serverId);
    }
    for (const serverId of online.keys()) {
      if (!seen.has(serverId)) online.delete(serverId);
    }
  }

  const unsubscribe = deps.subscribe(check);
  check();

  return {
    dispose() {
      disposed = true;
      unsubscribe();
    },
  };
}
