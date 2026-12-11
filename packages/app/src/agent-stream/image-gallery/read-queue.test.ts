import { expect, it } from "vitest";
import { createGalleryReadQueue } from "./read-queue";

it("bounds background IO, promotes selected queued images, and deduplicates readers", async () => {
  const queue = createGalleryReadQueue<string>();
  const started: string[] = [];
  const finish = new Map<string, (value: string) => void>();
  const read = (key: string) => () => {
    started.push(key);
    return new Promise<string>((resolve) => finish.set(key, resolve));
  };
  const first = queue.acquire("background", read("background"), false);
  const waiting = queue.acquire("older", read("older"), false);
  const selected = queue.acquire("selected", read("selected"), false);
  expect(started).toEqual(["background"]);
  const promoted = queue.acquire("selected", read("duplicate"));
  expect(started).toEqual(["background", "selected"]);
  expect(promoted).toBe(selected);
  finish.get("selected")!("selected");
  await selected;
  await Promise.resolve();
  expect(started).toEqual(["background", "selected"]);
  finish.get("background")!("background");
  await first;
  await Promise.resolve();
  expect(started).toEqual(["background", "selected", "older"]);
  finish.get("older")!("older");
  await waiting;
});

it("releases a failed read slot so the next image can load", async () => {
  const queue = createGalleryReadQueue<string>();
  const first = queue.acquire(
    "bad",
    async () => {
      throw new Error("missing");
    },
    false,
  );
  const second = queue.acquire("good", async () => "ready", false);
  await expect(first).rejects.toThrow("missing");
  await expect(second).resolves.toBe("ready");
});

it("allows at most two reads during rapid foreground navigation", async () => {
  const queue = createGalleryReadQueue<string>();
  let running = 0;
  let peak = 0;
  const finish: (() => void)[] = [];
  const promises = ["a", "b", "c", "d"].map((key) =>
    queue.acquire(key, async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise<void>((resolve) => finish.push(resolve));
      running -= 1;
      return key;
    }),
  );
  expect(finish).toHaveLength(2);
  for (let index = 0; index < 4; index += 1) {
    finish[index]!();
    await promises[index];
    await Promise.resolve();
  }
  expect(peak).toBe(2);
});
