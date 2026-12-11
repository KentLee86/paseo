import { expect, it, vi } from "vitest";
import type { FileVersion } from "@getpaseo/protocol/messages";
import type { ImageFileClient } from "./file-acquisition";
import { createImageFileVersions } from "./file-versions";

it("shares metadata observation and releases it after the last image leaves", async () => {
  let update: ((value: FileVersion) => void) | undefined;
  const initial: FileVersion = {
    status: "ready",
    cwd: "/",
    path: "a.png",
    size: 4,
    modifiedAt: "same-time",
    revision: "inode-a",
  };
  const unsubscribe = vi.fn(async () => undefined);
  const subscribeFile: NonNullable<ImageFileClient["subscribeFile"]> = vi.fn(
    async (_target, callback) => {
      update = callback;
      return {
        initial,
        unsubscribe,
        subscription: {
          subscriptionId: "test",
          ready: Promise.resolve({ subscriptionId: "test", requestId: "test", initial }),
          subscribe: () => () => {},
          release: unsubscribe,
        },
      };
    },
  );
  const client: ImageFileClient = { readFile: vi.fn(), subscribeFile };
  const versions = createImageFileVersions(client);
  const first = versions.retain("/", "a.png");
  const second = versions.retain("/", "a.png");
  await Promise.all([first.ready, second.ready]);
  expect(subscribeFile).toHaveBeenCalledTimes(1);
  update!({ ...initial, revision: "inode-b" });
  expect(versions.get(versions.keyFor("/", "a.png"))).toMatchObject({ revision: "inode-b" });
  const latest = versions.retain("/", "a.png");
  expect(await latest.ready).toMatchObject({ revision: "inode-b" });
  latest.release();
  first.release();
  expect(unsubscribe).not.toHaveBeenCalled();
  second.release();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it("does not overwrite a newer update with an older initial snapshot", async () => {
  const initial: FileVersion = {
    status: "ready",
    cwd: "/",
    path: "a.png",
    size: 4,
    modifiedAt: "same-time",
    revision: "a",
  };
  const subscribeFile: NonNullable<ImageFileClient["subscribeFile"]> = async (_target, update) => {
    update({ ...initial, revision: "b" });
    const unsubscribe = async () => undefined;
    return {
      initial,
      unsubscribe,
      subscription: {
        subscriptionId: "test",
        ready: Promise.resolve({ subscriptionId: "test", requestId: "test", initial }),
        subscribe: () => () => {},
        release: unsubscribe,
      },
    };
  };
  const versions = createImageFileVersions({ readFile: vi.fn(), subscribeFile });
  const lease = versions.retain("/", "a.png");
  expect(await lease.ready).toMatchObject({ revision: "b" });
  lease.release();
});

it("releases an observation that finishes after the image was closed", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const initial: FileVersion = { status: "missing", cwd: "/", path: "a.png" };
  const unsubscribe = vi.fn(async () => undefined);
  const subscribeFile: NonNullable<ImageFileClient["subscribeFile"]> = async () => {
    await gate;
    return {
      initial,
      unsubscribe,
      subscription: {
        subscriptionId: "test",
        ready: Promise.resolve({ subscriptionId: "test", requestId: "test", initial }),
        subscribe: () => () => {},
        release: unsubscribe,
      },
    };
  };
  const versions = createImageFileVersions({ readFile: vi.fn(), subscribeFile });
  const lease = versions.retain("/", "a.png");
  lease.release();
  finish();
  await lease.ready;
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(versions.get(versions.keyFor("/", "a.png"))).toBeUndefined();
});
