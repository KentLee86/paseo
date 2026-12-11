import { afterEach, expect, it, vi } from "vitest";
import type { AttachmentMetadata, AttachmentStore } from "./types";
import { __setAttachmentStoreForTests } from "./store";
import { resolveAttachmentPreviewUrl } from "./service";

vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  isAndroid: true,
}));

const attachment: AttachmentMetadata = {
  id: "preview",
  storageType: "native-file",
  storageKey: "/cache/preview.png",
  mimeType: "image/png",
  createdAt: 0,
};

afterEach(() => __setAttachmentStoreForTests(null));

it("builds an Android raster preview from native bytes without the filesystem URL", async () => {
  const store = {
    storageType: "native-file",
    readBytes: vi.fn(async () => new Uint8Array([0, 1, 255])),
    resolvePreviewUrl: vi.fn(async () => undefined),
  } as unknown as AttachmentStore;
  __setAttachmentStoreForTests(store);

  await expect(resolveAttachmentPreviewUrl(attachment)).resolves.toBe("data:image/png;base64,AAH/");
  expect(store.resolvePreviewUrl).not.toHaveBeenCalled();
});
