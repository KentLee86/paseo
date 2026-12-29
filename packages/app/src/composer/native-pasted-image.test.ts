import { describe, expect, it } from "vitest";
import { normalizeNativePastedImages, UnsupportedPastedImageError } from "./native-pasted-image";
import { createLocalFileAttachmentStore } from "@/attachments/local-file-attachment-store";
import { createTestAttachmentFileSystem } from "@/attachments/test-attachment-file-system";

describe("normalizeNativePastedImages", () => {
  it("copies an Android clipboard provider URI into the existing attachment store", async () => {
    const fileSystem = createTestAttachmentFileSystem();
    const store = createLocalFileAttachmentStore({
      storageType: "native-file",
      baseDirectoryName: "attachments",
      fileSystem,
      resolvePreviewUrl: async (attachment) => `file://${attachment.storageKey}`,
    });
    const uri = "content://clipboard.example/items/42";
    const bytes = new Uint8Array([137, 80, 78, 71]);
    fileSystem.setFile(uri, bytes);

    const [picked] = normalizeNativePastedImages([
      { uri, type: "image/png", fileSize: 0, fileName: "clipboard.png" },
    ]);
    const attachment = await store.save({ id: "clipboard", ...picked });

    expect(fileSystem.files.get("file:///cache/attachments/clipboard.png")).toEqual(bytes);
    expect(attachment).toMatchObject({ mimeType: "image/png", fileName: "clipboard.png" });
  });

  it("turns pasted native image files into the existing picked-image input", () => {
    expect(
      normalizeNativePastedImages([
        {
          fileName: "clipboard.jpg",
          fileSize: 128,
          type: "image/jpg",
          uri: "file:///cache/clipboard.jpg",
        },
        {
          fileName: "animation.gif",
          fileSize: 256,
          type: "image/gif",
          uri: "file:///cache/animation.gif",
        },
      ]),
    ).toEqual([
      {
        source: { kind: "file_uri", uri: "file:///cache/clipboard.jpg" },
        mimeType: "image/jpeg",
        fileName: "clipboard.jpg",
      },
      {
        source: { kind: "file_uri", uri: "file:///cache/animation.gif" },
        mimeType: "image/gif",
        fileName: "animation.gif",
      },
    ]);
  });

  it("rejects non-image content instead of swallowing it as an attachment", () => {
    expect(() =>
      normalizeNativePastedImages([
        {
          fileName: "notes.txt",
          fileSize: 12,
          type: "text/plain",
          uri: "file:///cache/notes.txt",
        },
      ]),
    ).toThrow(UnsupportedPastedImageError);
  });
});
