import { describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import {
  resolveLightboxImageFileName,
  saveLightboxImage,
  type SaveLightboxImageDeps,
} from "./save-lightbox-image";

function makeDeps(overrides: Partial<SaveLightboxImageDeps> = {}): SaveLightboxImageDeps {
  return {
    isAndroid: true,
    saveToAndroidGallery: vi.fn(async () => "content://media/external/images/media/42"),
    saveLocal: vi.fn(async () => {}),
    readAttachmentBytes: vi.fn(async () => new Uint8Array([1, 2, 3])),
    fetchBytes: vi.fn(async () => ({ bytes: new Uint8Array([4, 5, 6]), mimeType: "image/png" })),
    writeTempFile: vi.fn(async () => "file:///cache/temp-save.png"),
    downloadTempFile: vi.fn(async () => "file:///cache/temp-http.png"),
    deleteTempFile: vi.fn(async () => {}),
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

const attachment: AttachmentMetadata = {
  id: "att_1",
  mimeType: "image/png",
  storageType: "native-file",
  storageKey: "/cache/paseo-native-attachments/att_1.png",
  fileName: "diagram",
  byteSize: 1024,
  createdAt: 1,
};

describe("saveLightboxImage", () => {
  it("appends extension from mime type and strips unsafe filename characters", () => {
    expect(
      resolveLightboxImageFileName({
        attachment,
        uri: "file:///cache/paseo-native-attachments/att_1.png",
        mimeType: "image/png",
      }),
    ).toBe("diagram.png");
    expect(
      resolveLightboxImageFileName({
        attachment: { ...attachment, fileName: "a/b:c?.webp" },
        uri: "file:///cache/paseo-native-attachments/att_1.webp",
        mimeType: "image/webp",
      }),
    ).toBe("a_b_c_.webp");
  });

  it("saves Android file:// originals directly to MediaStore without reading bytes into JS", async () => {
    const deps = makeDeps();
    const result = await saveLightboxImage({
      attachment,
      uri: "file:///cache/paseo-image-thumbs/att_1.chat.jpg",
      deps,
    });
    expect(result).toEqual({
      savedTo: "gallery",
      location: "content://media/external/images/media/42",
      fileName: "diagram.png",
    });
    expect(deps.saveToAndroidGallery).toHaveBeenCalledWith({
      sourcePath: "file:///cache/paseo-native-attachments/att_1.png",
      fileName: "diagram.png",
      mimeType: "image/png",
    });
    expect(deps.readAttachmentBytes).not.toHaveBeenCalled();
    expect(deps.saveLocal).not.toHaveBeenCalled();
  });

  it("writes Android data URLs to a temp file, saves to gallery, and deletes the temp file", async () => {
    const deps = makeDeps();
    const result = await saveLightboxImage({
      attachment: null,
      uri: "data:image/png;base64,AAEC",
      deps,
    });
    expect(result.savedTo).toBe("gallery");
    expect(deps.writeTempFile).toHaveBeenCalledWith(
      new Uint8Array([0, 1, 2]),
      expect.stringMatching(/\.png$/),
    );
    expect(deps.saveToAndroidGallery).toHaveBeenCalled();
    expect(deps.deleteTempFile).toHaveBeenCalledWith("file:///cache/temp-save.png");
  });

  it("falls back to saveLocalFile on non-Android platforms or when gallery saving is unavailable", async () => {
    const deps = makeDeps({ isAndroid: false });
    const result = await saveLightboxImage({
      attachment,
      uri: "blob:preview",
      deps,
    });
    expect(result.savedTo).toBe("share-or-download");
    expect(deps.saveToAndroidGallery).not.toHaveBeenCalled();
    expect(deps.readAttachmentBytes).toHaveBeenCalledWith(attachment);
    expect(deps.saveLocal).toHaveBeenCalledWith({
      parts: [new Uint8Array([1, 2, 3])],
      fileName: "diagram.png",
      mimeType: "image/png",
    });
  });
});
