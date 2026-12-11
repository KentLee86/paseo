import { describe, expect, it } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import type { FileVersion } from "@getpaseo/protocol/messages";
import { imageFileVersions } from "./file-versions";
import {
  createAssistantImageFileAcquisition,
  type AssistantImageFileAcquisitionPort,
  type ImageFileClient,
} from "./file-acquisition";

class MemoryFileAcquisitionPort implements AssistantImageFileAcquisitionPort {
  readonly reads: Array<{ cwd: string; path: string }> = [];

  async readFile(cwd: string, path: string) {
    this.reads.push({ cwd, path });
    return {
      kind: "image" as const,
      path,
      mime: "image/png",
      size: 4,
      modifiedAt: "1",
      bytes: new Uint8Array([1, 2, 3, 4]),
    };
  }

  async persist(input: { id: string; mimeType: string; fileName: string | null }) {
    return {
      id: input.id,
      mimeType: input.mimeType,
      storageType: "web-indexeddb" as const,
      storageKey: input.id,
      fileName: input.fileName,
      byteSize: 4,
      createdAt: 1,
    } satisfies AttachmentMetadata;
  }
}

describe("assistant image file acquisition", () => {
  it("skips obsolete queued versions before reading original bytes", async () => {
    const port = new MemoryFileAcquisitionPort();
    const initial: FileVersion = {
      status: "ready",
      cwd: "/workspace",
      path: "queued.png",
      size: 4,
      modifiedAt: "same-time",
      revision: "a",
    };
    let notify: ((value: FileVersion) => void) | undefined;
    const subscribeFile: NonNullable<ImageFileClient["subscribeFile"]> = async (
      _target,
      update,
    ) => {
      notify = update;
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
    const client = {
      readFile: (cwd: string, path: string) => port.readFile(cwd, path),
      subscribeFile,
    };
    const lease = imageFileVersions(client).retain("/workspace", "queued.png");
    await lease.ready;
    const acquisition = createAssistantImageFileAcquisition({
      client,
      port,
      resolution: { kind: "file_rpc", cwd: "/workspace", path: "queued.png" },
      version: initial,
      serverId: "server",
      occurrenceKey: "post",
      unavailableMessage: "missing",
    });
    notify!({ ...initial, revision: "b" });
    await expect(acquisition?.locate()).rejects.toThrow("Image changed");
    expect(port.reads).toEqual([]);
    lease.release();
  });
  it("shares one file version across posts and changes identity when the same path is replaced", async () => {
    const common = {
      port: new MemoryFileAcquisitionPort(),
      resolution: { kind: "file_rpc" as const, cwd: "/workspace", path: "same.png" },
      serverId: "server",
      unavailableMessage: "missing",
      version: {
        status: "ready" as const,
        cwd: "/workspace",
        path: "same.png",
        size: 4,
        modifiedAt: "same-time",
        revision: "inode-a",
      },
    };
    const first = createAssistantImageFileAcquisition({ ...common, occurrenceKey: "post-1" });
    const second = createAssistantImageFileAcquisition({ ...common, occurrenceKey: "post-2" });
    const replaced = createAssistantImageFileAcquisition({
      ...common,
      occurrenceKey: "post-1",
      version: { ...common.version, revision: "inode-b" },
    });
    expect(first?.key).toBe(second?.key);
    expect(replaced?.key).not.toBe(first?.key);
    expect((await replaced?.locate())?.id).not.toBe((await first?.locate())?.id);
  });
  it("recreates the same acquisition with a live port after reconnect", async () => {
    const common = {
      resolution: { kind: "file_rpc" as const, cwd: "/workspace", path: "reconnect.png" },
      serverId: "server",
      occurrenceKey: "agent:message:reconnect-image",
      unavailableMessage: "Image unavailable",
    };
    const disconnected = createAssistantImageFileAcquisition({ ...common, port: null });
    const connectedPort = new MemoryFileAcquisitionPort();
    const connected = createAssistantImageFileAcquisition({ ...common, port: connectedPort });

    expect(disconnected?.key).toBe(connected?.key);
    await expect(disconnected?.locate()).rejects.toThrow("Image unavailable");
    await expect(connected?.locate()).resolves.toMatchObject({ mimeType: "image/png" });
    expect(connectedPort.reads).toEqual([{ cwd: "/workspace", path: "reconnect.png" }]);
  });
});
