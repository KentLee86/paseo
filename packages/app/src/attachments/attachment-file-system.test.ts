import { expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({
  bytes: vi.fn(),
  bytesSync: vi.fn(),
  move: vi.fn(),
}));

vi.mock("expo-file-system", () => ({
  File: class {
    bytes = reads.bytes;
    bytesSync = reads.bytesSync;
  },
}));

vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  moveAsync: reads.move,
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

it("moves only temporary picker images and permits fallback when rename fails", async () => {
  const fs = createExpoAttachmentFileSystem();
  const to = "file:///cache/attachments/a.jpeg";
  for (const from of [
    "content://media/1",
    "file:///cache/OtherFolder/aa-bb.jpeg",
    "file:///cache/ImagePicker/../a.jpg",
    "file:///cache/a.jpg",
  ]) {
    expect(await fs.movePickerFile!({ from, to })).toBe(false);
  }
  expect(reads.move).not.toHaveBeenCalled();
  const from = "file:///cache/ImagePicker/aa-bb.jpeg";
  expect(await fs.movePickerFile!({ from, to })).toBe(true);
  expect(reads.move).toHaveBeenCalledWith({ from, to });
  reads.move.mockRejectedValueOnce(new Error("rename failed"));
  expect(await fs.movePickerFile!({ from, to })).toBe(false);
});
