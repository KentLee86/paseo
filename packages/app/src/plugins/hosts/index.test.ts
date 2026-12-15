import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { createPluginHosts, type PluginHostsSource } from "./index";

function registry() {
  const hosts = [
    { serverId: "a", label: "Alpha", password: "secret" },
    { serverId: "b", label: "Beta", password: "secret" },
  ];
  const snapshots = new Map<string, NonNullable<ReturnType<PluginHostsSource["getSnapshot"]>>>();
  const listeners = new Set<() => void>();
  const source: PluginHostsSource = {
    getHosts: () => hosts,
    getSnapshot: (id) => snapshots.get(id) ?? null,
    subscribeAll(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeHostList(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const lifetime = new AbortController();
  const runtime = createPluginHosts(source, lifetime.signal);
  return {
    hosts,
    snapshots,
    listeners,
    lifetime,
    runtime,
    source,
    publish() {
      for (const listener of listeners) listener();
    },
  };
}
function ignoreUpdate() {}

function connection(id: string) {
  return new DaemonClient({ url: `ws://${id}`, clientId: "test", reconnect: { enabled: false } });
}

describe("plugin host access", () => {
  it("publishes credential-free configured hosts and only changes snapshots when summaries change", () => {
    const h = registry();
    expect(h.runtime.getSnapshot()).toEqual([
      { serverId: "a", label: "Alpha", status: "offline" },
      { serverId: "b", label: "Beta", status: "offline" },
    ]);
    const before = h.runtime.getSnapshot();
    h.publish();
    expect(h.runtime.getSnapshot()).toBe(before);
    let updates = 0;
    h.runtime.subscribe(() => updates++);
    h.snapshots.set("b", { connectionStatus: "connecting", client: null });
    h.publish();
    expect(updates).toBe(1);
    expect(h.runtime.getSnapshot()[1].status).toBe("connecting");
    h.hosts[1].label = "Renamed";
    h.publish();
    expect(h.runtime.getSnapshot()[1].label).toBe("Renamed");
    h.lifetime.abort();
    expect(h.listeners.size).toBe(0);
  });

  it("rejects unknown and disconnected targets without falling through to another host", () => {
    const h = registry();
    h.snapshots.set("a", { connectionStatus: "online", client: connection("a") });
    expect(() => h.runtime.getPaseoClient("missing")).toThrow("Unknown Paseo host: missing");
    expect(() => h.runtime.getPaseoClient("b")).toThrow("Paseo host is disconnected: b");
    h.lifetime.abort();
  });

  it("isolates installation lifetimes and releases APIs when a connection is replaced", async () => {
    const h = registry();
    const client = connection("b");
    h.snapshots.set("b", { connectionStatus: "online", client });
    h.publish();
    const otherLifetime = new AbortController();
    const other = createPluginHosts(h.source, otherLifetime.signal);
    const api = h.runtime.getPaseoClient("b");
    expect(api).toBe(h.runtime.getPaseoClient("b"));
    expect(api).not.toBe(other.getPaseoClient("b"));
    expect(api).not.toHaveProperty("connect");
    expect(api).not.toHaveProperty("close");
    api.agents.subscribe(ignoreUpdate);
    h.snapshots.set("b", { connectionStatus: "offline", client });
    h.publish();
    expect(() => h.runtime.getPaseoClient("b")).toThrow("disconnected");
    expect(() => api.config.get()).toThrow("Paseo host is disconnected: b");
    h.snapshots.set("b", { connectionStatus: "online", client });
    h.publish();
    expect(h.runtime.getPaseoClient("b")).toBe(api);
    h.snapshots.set("b", { connectionStatus: "online", client: connection("new-b") });
    h.publish();
    expect(() => api.agents.subscribe(ignoreUpdate)).toThrow("disposed");
    expect(() => api.config.get()).toThrow("Paseo client is released: b");
    expect(h.runtime.getPaseoClient("b")).not.toBe(api);
    h.lifetime.abort();
    expect(() => h.runtime.getPaseoClient("b")).toThrow("Plugin has stopped");
    expect(() => other.getPaseoClient("b").agents.subscribe(ignoreUpdate)).not.toThrow();
    otherLifetime.abort();
  });
});

it("reacquires a fresh API after explicit disposal without affecting a later borrower", async () => {
  const h = registry();
  h.snapshots.set("b", { connectionStatus: "online", client: connection("b") });
  const first = h.runtime.getPaseoClient("b");
  await first.dispose();
  const second = h.runtime.getPaseoClient("b");
  expect(second).not.toBe(first);
  expect(() => second.agents.subscribe(ignoreUpdate)).not.toThrow();
  expect(() => first.config.get()).toThrow("Paseo client is released: b");
  await first.dispose();
  expect(h.runtime.getPaseoClient("b")).toBe(second);
  h.lifetime.abort();
  expect(() => second.agents.subscribe(ignoreUpdate)).toThrow("disposed");
});

const lookup = defineRpc({
  name: "stash.lookup",
  input: z
    .string()
    .min(1)
    .transform((name) => name.trim()),
  output: z.object({ text: z.string() }),
});
const changes = defineSubscription({
  name: "stash.changes",
  input: lookup.input,
  event: lookup.output,
});

function rpcHosts() {
  const h = registry();
  const a = connection("a");
  const b = connection("b");
  h.snapshots.set("a", { connectionStatus: "online", client: a });
  h.snapshots.set("b", { connectionStatus: "online", client: b });
  const originInvoke = vi.spyOn(a, "invokePluginRpc");
  const originObserve = vi.spyOn(a, "observePluginRpc");
  const invoke = vi.spyOn(b, "invokePluginRpc").mockResolvedValue({ text: "from beta" });
  type Observation = ReturnType<DaemonClient["observePluginRpc"]>;
  let observer: Parameters<Observation["subscribe"]>[0] | undefined;
  const release = vi.fn(async () => undefined);
  const observe = vi.spyOn(b, "observePluginRpc").mockImplementation((_, __, ___, options) => {
    options?.signal?.addEventListener("abort", () => void release(), { once: true });
    return {
      ready: Promise.resolve({ requestId: "request", subscriptionId: "sub" }),
      subscriptionId: "sub",
      subscribe(listener) {
        observer = listener;
        return () => {
          observer = undefined;
        };
      },
      release,
    };
  });
  return {
    ...h,
    invoke,
    observe,
    originInvoke,
    originObserve,
    release,
    event(event: unknown) {
      observer?.update({ type: "plugin.rpc.event", payload: { subscriptionId: "sub", event } });
    },
    rpc: (serverId: string, input = " name ") => h.runtime.rpc("stash", serverId, lookup, input),
    stream: (serverId: string, input = " name ", signal?: AbortSignal) => {
      const event = vi.fn();
      const handle = h.runtime.subscribeRpc("stash", serverId, changes, input, event, { signal });
      return { event, handle };
    },
  };
}

describe("cross-host plugin calls", () => {
  it("invokes and subscribes on the named host under the same plugin ID", async () => {
    const h = rpcHosts();
    await expect(h.rpc("b")).resolves.toEqual({ text: "from beta" });
    expect(h.invoke).toHaveBeenCalledExactlyOnceWith("stash", lookup.name, " name ");
    const { event, handle } = h.stream("b");
    await handle.ready;
    expect(h.observe).toHaveBeenCalledExactlyOnceWith("stash", changes.name, " name ", {
      signal: expect.any(AbortSignal),
    });
    h.event({ text: "new value", ignored: true });
    expect(event).toHaveBeenCalledExactlyOnceWith({ text: "new value" });
    expect(h.originInvoke).not.toHaveBeenCalled();
    expect(h.originObserve).not.toHaveBeenCalled();
    await handle.release();
    h.lifetime.abort();
  });

  it("rejects unknown and offline hosts without trying the origin", async () => {
    const h = rpcHosts();
    h.snapshots.set("b", { connectionStatus: "offline", client: null });
    for (const [host, error] of [
      ["missing", "Unknown Paseo host: missing"],
      ["b", "Paseo host is disconnected: b"],
    ]) {
      await expect(h.rpc(host)).rejects.toThrow(error);
      await expect(h.stream(host).handle.ready).rejects.toThrow(error);
    }
    expect(h.originInvoke).not.toHaveBeenCalled();
    expect(h.originObserve).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(h.observe).not.toHaveBeenCalled();
    h.lifetime.abort();
  });

  it("propagates missing-plugin errors received from the target daemon", async () => {
    const h = rpcHosts();
    const error = new Error("Plugin is not available: stash");
    h.invoke.mockRejectedValueOnce(error);
    h.observe.mockReturnValueOnce({
      subscriptionId: null,
      ready: Promise.reject(error),
      subscribe: () => () => undefined,
      release: async () => undefined,
    });
    await expect(h.stream("b").handle.ready).rejects.toBe(error);
    await expect(h.rpc("b")).rejects.toBe(error);
    expect(h.originInvoke).not.toHaveBeenCalled();
    expect(h.originObserve).not.toHaveBeenCalled();
    h.lifetime.abort();
  });

  it("validates input, RPC output and subscription events", async () => {
    const h = rpcHosts();
    await expect(h.rpc("b", "")).rejects.toBeInstanceOf(z.ZodError);
    await expect(h.stream("b", "").handle.ready).rejects.toBeInstanceOf(z.ZodError);
    expect(h.invoke).not.toHaveBeenCalled();
    expect(h.observe).not.toHaveBeenCalled();

    h.invoke.mockResolvedValueOnce({ text: 42 });
    await expect(h.rpc("b")).rejects.toBeInstanceOf(z.ZodError);
    const { event, handle } = h.stream("b");
    await handle.ready;
    h.event({ text: 42 });
    h.event({ text: "late" });
    expect(h.release).toHaveBeenCalled();
    expect(event).not.toHaveBeenCalled();
    h.lifetime.abort();
  });

  it.each(["stop", "replace"])("releases in-flight calls on %s", async (end) => {
    const h = rpcHosts();
    const parseOutput = vi.spyOn(lookup.output, "parseAsync");
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<unknown>();
    h.invoke.mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });
    const pending = h.rpc("b");
    const { event, handle } = h.stream("b");
    await handle.ready;
    await started.promise;
    if (end === "stop") h.lifetime.abort();
    else {
      h.snapshots.set("b", { connectionStatus: "online", client: connection("new-b") });
      h.publish();
    }
    await expect(pending).rejects.toThrow(
      end === "stop" ? "Plugin has stopped" : "Paseo client is released: b",
    );
    response.resolve({ text: "late" });
    await setImmediate();
    expect(parseOutput).not.toHaveBeenCalled();
    parseOutput.mockRestore();
    h.event({ text: "late" });
    expect(h.release).toHaveBeenCalled();
    expect(event).not.toHaveBeenCalled();
    if (end === "stop") {
      await expect(h.rpc("b")).rejects.toThrow("Plugin has stopped");
      await expect(h.stream("b").handle.ready).rejects.toThrow("Plugin has stopped");
    }
    h.lifetime.abort();
  });

  it("does not open an already-aborted subscription and releases on caller abort", async () => {
    const h = rpcHosts();
    const canceled = new AbortController();
    canceled.abort();
    await expect(h.stream("b", "name", canceled.signal).handle.ready).rejects.toThrow("released");
    expect(h.observe).not.toHaveBeenCalled();
    const caller = new AbortController();
    const { event, handle } = h.stream("b", "name", caller.signal);
    await handle.ready;
    caller.abort();
    h.event({ text: "late" });
    expect(h.release).toHaveBeenCalled();
    expect(event).not.toHaveBeenCalled();
    h.lifetime.abort();
  });
});
