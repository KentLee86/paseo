import { expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({
  bytes: vi.fn(),
  bytesSync: vi.fn(),
}));

vi.mock("expo-file-system", () => ({
  File: class {
    bytes = reads.bytes;
    bytesSync = reads.bytesSync;
  },
}));

vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
}));

import { createExpoAttachmentFileSystem } from "./attachment-file-system";

it("uses the synchronous native read when the asynchronous bridge result is absent", async () => {
  reads.bytes.mockResolvedValueOnce(undefined);
  reads.bytesSync.mockReturnValueOnce(new Uint8Array([0, 1, 255]));

  await expect(
    createExpoAttachmentFileSystem().readBytes("file:///cache/image.png"),
  ).resolves.toEqual(new Uint8Array([0, 1, 255]));
  expect(reads.bytesSync).toHaveBeenCalledOnce();
});
