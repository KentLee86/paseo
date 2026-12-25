import type { PaseoApi } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  PluginRpcContract,
  PluginSubscriptionContract,
  RpcOutput,
  SubscriptionEvent,
} from "@getpaseo/plugin";
import type {
  hostRpc,
  hostSubscribe,
  PluginHostSummary,
  PluginSubscriptionHandle,
} from "@getpaseo/plugin/client";
import { callPluginRpc, subscribePluginRpc } from "@getpaseo/plugin/client/host";
import {
  createHostServerChannel,
  createServerPaseoApi,
  createServerPluginInvoke,
  type ServerChannel,
} from "../server-channel";
import { createPluginSubscribe } from "../subscriptions";

export interface PluginHostsSource {
  getHosts(): readonly { serverId: string; label: string }[];
  getSnapshot(serverId: string): {
    connectionStatus: PluginHostSummary["status"];
    client: DaemonClient | null;
  } | null;
  subscribeAll(listener: () => void): () => void;
  subscribeHostList(listener: () => void): () => void;
}

interface BorrowedHost {
  channel: ServerChannel;
  lifetime: AbortController;
  api?: PaseoApi;
}

/** Each evaluated installation owns its borrowed server-anchored APIs and registry subscriptions. */
export function createPluginHosts(source: PluginHostsSource, signal: AbortSignal) {
  const clients = new Map<string, BorrowedHost>();
  const listeners = new Set<() => void>();
  let snapshot: readonly PluginHostSummary[] = [];

  function readHosts(): readonly PluginHostSummary[] {
    return source.getHosts().map(({ serverId, label }) => ({
      serverId,
      label,
      status: source.getSnapshot(serverId)?.connectionStatus ?? "offline",
    }));
  }

  function assertOnlineHost(serverId: string): void {
    if (signal.aborted) throw new Error("Plugin has stopped");
    if (!source.getHosts().some((host) => host.serverId === serverId)) {
      throw new Error(`Unknown Paseo host: ${serverId}`);
    }
    const host = source.getSnapshot(serverId);
    if (host?.connectionStatus !== "online" || !host.client) {
      throw new Error(`Paseo host is disconnected: ${serverId}`);
    }
  }

  function borrow(serverId: string): BorrowedHost {
    assertOnlineHost(serverId);
    const existing = clients.get(serverId);
    if (existing) return existing;
    const entry: BorrowedHost = {
      channel: createHostServerChannel(source, serverId),
      lifetime: new AbortController(),
    };
    clients.set(serverId, entry);
    return entry;
  }

  function refresh() {
    const currentIds = new Set(source.getHosts().map((host) => host.serverId));
    for (const [serverId, entry] of clients) {
      if (!currentIds.has(serverId)) {
        clients.delete(serverId);
        entry.lifetime.abort();
      }
    }
    const next = readHosts();
    if (JSON.stringify(snapshot) === JSON.stringify(next)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  snapshot = readHosts();
  const unsubscribeRuntime = source.subscribeAll(refresh);
  const unsubscribeHosts = source.subscribeHostList(refresh);

  function stop() {
    unsubscribeRuntime();
    unsubscribeHosts();
    listeners.clear();
    for (const entry of clients.values()) entry.lifetime.abort();
    clients.clear();
  }

  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      if (signal.aborted) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getPaseoClient(serverId: string): PaseoApi {
      const entry = borrow(serverId);
      if (entry.api) return entry.api;
      const api = createServerPaseoApi({
        channel: entry.channel,
        signal: entry.lifetime.signal,
        requireOnline: true,
        onDispose: () => {
          if (entry.api === api) entry.api = undefined;
        },
      });
      entry.api = api;
      return api;
    },
    async rpc<C extends PluginRpcContract>(
      pluginId: string,
      serverId: string,
      contract: C,
      input: Parameters<typeof hostRpc<C>>[2],
    ): Promise<RpcOutput<C>> {
      const { channel, lifetime } = borrow(serverId);
      const invoke = createServerPluginInvoke({
        channel,
        pluginId,
        lifetime: lifetime.signal,
      });
      return new Promise<RpcOutput<C>>((resolveOutput, reject) => {
        const released = () =>
          new Error(
            signal.aborted ? "Plugin has stopped" : `Paseo client is released: ${serverId}`,
          );
        const abort = () => reject(released());
        if (lifetime.signal.aborted) {
          abort();
          return;
        }
        lifetime.signal.addEventListener("abort", abort, { once: true });
        void callPluginRpc<C["input"], C["output"]>(
          contract,
          async (method, wireInput) => {
            // Check the input without forwarding its parsed/possibly transformed value.
            await contract.input.parseAsync(wireInput);
            if (lifetime.signal.aborted) throw released();
            const output = await invoke(method, wireInput);
            if (lifetime.signal.aborted) throw released();
            return output;
          },
          input,
        ).then(
          (output) => {
            lifetime.signal.removeEventListener("abort", abort);
            resolveOutput(output as RpcOutput<C>);
            return undefined;
          },
          (error: unknown) => {
            lifetime.signal.removeEventListener("abort", abort);
            reject(error);
            return undefined;
          },
        );
      });
    },
    subscribeRpc<C extends PluginSubscriptionContract>(
      pluginId: string,
      serverId: string,
      contract: C,
      input: Parameters<typeof hostSubscribe<C>>[2],
      onEvent: (event: SubscriptionEvent<C>) => void,
      options?: { signal?: AbortSignal },
    ): PluginSubscriptionHandle {
      try {
        const { channel, lifetime } = borrow(serverId);
        const handle = subscribePluginRpc<C["input"], C["event"]>(
          contract,
          createPluginSubscribe({
            channel,
            pluginId,
            lifetime: lifetime.signal,
            signal: options?.signal,
          }),
          input,
          onEvent,
        );
        void handle.ready.catch(() => undefined);
        return handle;
      } catch (error) {
        const ready = Promise.reject(error);
        void ready.catch(() => undefined);
        return Object.assign(() => undefined, { ready, release: async () => undefined });
      }
    },
  };
}
