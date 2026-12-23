import { AppRegistry } from "react-native";
import {
  KEEP_ALIVE_TASK,
  ONE_SHOT_SYNC_TASK,
  liveStatusNative,
  type LiveStatusNative,
  type LiveStatusSyncTaskData,
} from "../../modules/paseo-live-status";
import { indicatorPace } from "@/components/indicator-motion/pace";
import { isAndroid } from "@/constants/platform";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import {
  createLiveStatusProducer,
  type LiveStatusProducer,
  type ProducerHostRuntime,
  type ProducerNative,
} from "./producer";
import { isHostLiveForSnapshot } from "./host-online";
import { runOneShotSync } from "./one-shot-sync";
import { createPushConfigSync } from "./push-config-sync";
import { liveStatusCopy } from "./strings";

let producer: LiveStatusProducer | null = null;
let releaseKeepAlive: (() => void) | null = null;

// Native opens this task while the screen is on so RN keeps JS timers (ping, heartbeat, reconnect
// backoff) running in the background, and finishes it with `finishTask` when the screen goes off.
// The promise only has to stay pending; a later start resolves the previous one, whose late
// `notifyTaskFinished` RN ignores for a task that is no longer running.
function keepAliveTask(): Promise<void> {
  releaseKeepAlive?.();
  return new Promise<void>((resolve) => {
    releaseKeepAlive = resolve;
  });
}

function hostRuntime(): ProducerHostRuntime {
  const store = getHostRuntimeStore();
  return {
    getHosts: () => store.getHosts(),
    isOnline: (serverId) => isHostLiveForSnapshot(store.getSnapshot(serverId)),
    subscribeAll: (listener) => store.subscribeAll(listener),
    subscribeHostList: (listener) => store.subscribeHostList(listener),
    acquireDirectoryDemand: (serverId) => store.acquireDirectoryDemand(serverId),
    ensureConnectedAll: (options) => store.ensureConnectedAll(options),
    boot: () => {
      store
        .boot()
        .catch((error: unknown) => console.warn("[LiveStatus] host runtime boot failed", error));
    },
    isHostRegistryLoaded: () => store.isHostRegistryLoaded(),
  };
}

// Native starts this with the screen off when a host's push went stale. The task ends when the
// promise settles; native also gives up after 15 s.
async function oneShotSyncTask(data: LiveStatusSyncTaskData | undefined): Promise<void> {
  await runOneShotSync(
    {
      runtime: hostRuntime(),
      subscribeSessions: (listener) =>
        useSessionStore.subscribe((state) => state.sessions, listener),
      syncNow: () => producer?.syncNow(),
      pingConnected: () => {
        const store = getHostRuntimeStore();
        for (const host of store.getHosts()) {
          // Rejects at once without a connected transport; a late pong needs no handling.
          store
            .getClient(host.serverId)
            ?.measureLatency()
            .catch(() => {});
        }
      },
      timers: { setTimeout, clearTimeout },
      now: Date.now,
    },
    { serverIds: data?.serverIds },
  );
}

function producerNative(native: LiveStatusNative): ProducerNative {
  return {
    setSnapshot: (json) => native.setSnapshot(json),
    onWake: (listener) => {
      const subscription = native.addListener("onWake", listener);
      return () => subscription.remove();
    },
  };
}

/** Keeps the app's running indicators still while the phone saves power. */
function followPowerSave(native: LiveStatusNative): void {
  // Lives as long as the process. Older native builds lack the function.
  if (typeof native.isPowerSaveMode !== "function") return;
  native.addListener("onPowerSave", ({ on }) => indicatorPace.set("powerSave", on));
  indicatorPace.set("powerSave", native.isPowerSaveMode());
}

/** Starts the live status producer on Android builds that ship the PaseoLiveStatus module. */
export function startLiveStatus(): void {
  const native = liveStatusNative;
  if (!isAndroid || !native || producer) return;
  followPowerSave(native);
  AppRegistry.registerHeadlessTask(KEEP_ALIVE_TASK, () => keepAliveTask);
  AppRegistry.registerHeadlessTask(ONE_SHOT_SYNC_TASK, () => oneShotSyncTask);
  producer = createLiveStatusProducer({
    runtime: hostRuntime(),
    sessions: {
      getSessions: () => useSessionStore.getState().sessions,
      subscribeSessions: (listener) =>
        useSessionStore.subscribe((state) => state.sessions, listener),
    },
    native: producerNative(native),
    strings: () => liveStatusCopy().summary,
    now: Date.now,
  });
  producer.setActive(native.getStatus().enabled);
  // Lives as long as the process, like the producer. Builds without the push config functions keep
  // whatever config they have.
  if (typeof native.setPushConfig === "function") {
    const store = getHostRuntimeStore();
    const runtime = hostRuntime();
    createPushConfigSync({
      listHosts: () => runtime.getHosts(),
      isOnline: (serverId) => runtime.isOnline(serverId),
      subscribe: (listener) => {
        const offHosts = runtime.subscribeAll(listener);
        const offList = runtime.subscribeHostList(listener);
        return () => {
          offHosts();
          offList();
        };
      },
      getClient: (serverId) => store.getClient(serverId),
      native,
      log: (event) => console.info("[LiveStatus]", JSON.stringify(event)),
    });
  }
  // Native starts either task only after this, so it never starts an unregistered task.
  native.jsReady();
}

/** The settings switch already wrote `enabled` natively; this starts or stops sending snapshots. */
export function setLiveStatusActive(enabled: boolean): void {
  producer?.setActive(enabled);
}
