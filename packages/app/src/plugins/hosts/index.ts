import { createPaseoApi, type PaseoApi } from "@getpaseo/client";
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

interface BorrowedConnection {
  client: DaemonClient;
  lifetime: AbortController;
  api?: PaseoApi;
}

/** Each evaluated installation owns its borrowed connections and registry subscriptions. */
export function createPluginHosts(source: PluginHostsSource, signal: AbortSignal) {
  const clients = new Map<string, BorrowedConnection>();
  const listeners = new Set<() => void>();
  let snapshot: readonly PluginHostSummary[] = [];
  function readHosts(): readonly PluginHostSummary[] {
    return source.getHosts().map(({ serverId, label }) => ({
      serverId,
      label,
      status: source.getSnapshot(serverId)?.connectionStatus ?? "offline",
    }));
  }
  function resolve(serverId: string): DaemonClient {
    if (signal.aborted) throw new Error("Plugin has stopped");
    if (!source.getHosts().some((host) => host.serverId === serverId)) {
      throw new Error(`Unknown Paseo host: ${serverId}`);
    }
    const host = source.getSnapshot(serverId);
    if (host?.connectionStatus !== "online" || !host.client) {
      throw new Error(`Paseo host is disconnected: ${serverId}`);
    }
    return host.client;
  }
  function borrow(serverId: string): BorrowedConnection {
    const client = resolve(serverId);
    const existing = clients.get(serverId);
    if (existing?.client === client) return existing;
    existing?.lifetime.abort();
    const entry = { client, lifetime: new AbortController() };
    clients.set(serverId, entry);
    return entry;
  }
  function refresh() {
    for (const [serverId, entry] of clients) {
      if (
        !source.getHosts().some((host) => host.serverId === serverId) ||
        source.getSnapshot(serverId)?.client !== entry.client
      ) {
        entry.lifetime.abort();
        clients.delete(serverId);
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
      const { client, lifetime } = entry;
      // Guard even retained SDK handles against unload, offline calls, and replaced connections.
      // Methods keep the real receiver because DaemonClient owns private state.
      const borrowed = new Proxy(client, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key, target);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (lifetime.signal.aborted || entry.api !== api) {
              throw new Error(`Paseo client is released: ${serverId}`);
            }
            if (resolve(serverId) !== client) {
              throw new Error(`Paseo connection changed; call getPaseoClient again: ${serverId}`);
            }
            return Reflect.apply(value, target, args);
          };
        },
      });
      const api = createPaseoApi(borrowed, { signal: lifetime.signal });
      const dispose = api.dispose;
      api.dispose = () => {
        if (entry.api === api) entry.api = undefined;
        return dispose();
      };
      entry.api = api;
      return api;
    },
    async rpc<C extends PluginRpcContract>(
      pluginId: string,
      serverId: string,
      contract: C,
      input: Parameters<typeof hostRpc<C>>[2],
    ): Promise<RpcOutput<C>> {
      const { client, lifetime } = borrow(serverId);
      return new Promise<RpcOutput<C>>((resolveOutput, reject) => {
        const released = () =>
          new Error(
            signal.aborted ? "Plugin has stopped" : `Paseo client is released: ${serverId}`,
          );
        const abort = () => reject(released());
        lifetime.signal.addEventListener("abort", abort, { once: true });
        void callPluginRpc<C["input"], C["output"]>(
          contract,
          async (method, wireInput) => {
            // Check the input without forwarding its parsed/possibly transformed value.
            await contract.input.parseAsync(wireInput);
            if (lifetime.signal.aborted) throw released();
            if (resolve(serverId) !== client) throw released();
            const output = await client.invokePluginRpc(pluginId, method, wireInput);
            if (lifetime.signal.aborted) throw released();
            return output;
          },
          input,
        ).then(
          (output) => {
            lifetime.signal.removeEventListener("abort", abort);
            // RpcOutput names the wire type; keep the parsed value returned by useRpc.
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
        const { client, lifetime } = borrow(serverId);
        const handle = subscribePluginRpc<C["input"], C["event"]>(
          contract,
          createPluginSubscribe({
            client,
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
