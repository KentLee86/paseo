import { useEffect, useRef, useSyncExternalStore } from "react";
import type { AssistantImageAcquisition } from "./file-acquisition";
import { imageFileVersions } from "./file-versions";
import { useRetainedPanelActive } from "@/components/retained-panel";

/** One subscription per host/path, shared by body, lightbox and neighbor acquisition. */
export function useObservedImageAcquisitions(
  acquisitions: readonly (AssistantImageAcquisition | null)[],
) {
  const previous = useRef(new Map<string, AssistantImageAcquisition>());
  const active = useRetainedPanelActive();
  const signature = JSON.stringify(
    acquisitions.map((item) =>
      item?.observation ? [item.observation.cwd, item.observation.path] : null,
    ),
  );
  const client = acquisitions.find((item) => item?.observation)?.observation?.client;
  const tracker = client && active ? imageFileVersions(client) : null;
  const keys = acquisitions.flatMap((item) =>
    item?.observation && tracker
      ? [tracker.keyFor(item.observation.cwd, item.observation.path)]
      : [],
  );
  useSyncExternalStore(
    tracker?.subscribe ?? (() => () => {}),
    () => tracker?.snapshot(keys) ?? 0,
    () => 0,
  );
  useEffect(() => {
    if (!tracker) return;
    const targets: Array<[string, string] | null> = JSON.parse(signature);
    const retained = targets.flatMap((target) => (target ? [tracker.retain(...target)] : []));
    return () => retained.forEach((item) => item.release());
  }, [tracker, signature]);
  const next = new Map<string, AssistantImageAcquisition>();
  const result = acquisitions.map((item) => {
    if (!active) return null;
    if (!item?.observation || !tracker || !item.withVersion) return item;
    const version = tracker.get(tracker.keyFor(item.observation.cwd, item.observation.path));
    if (!version) return null;
    const versioned = item.withVersion(version);
    const cached = previous.current.get(versioned.key);
    const value = cached && cached.observation?.client === client ? cached : versioned;
    next.set(versioned.key, value);
    return value;
  });
  previous.current = next;
  return result;
}
