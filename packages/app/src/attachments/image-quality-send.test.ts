import { expect, it, vi } from "vitest";
import { prepareImageAttachmentsForSend } from "./service";
import type { AttachmentMetadata } from "./types";

const { readBytes, encodeBase64, current } = vi.hoisted(() => ({
  readBytes: vi.fn(async () => Uint8Array.of(12, 34)),
  encodeBase64: vi.fn(async () => "DCI="),
  current: vi.fn(async () => "low"),
}));
vi.mock("@/constants/platform", () => ({ isAndroid: true }));
vi.mock("./store", () => ({ getAttachmentStore: async () => ({ readBytes, encodeBase64 }) }));
vi.mock("./image-quality-preference", () => ({ imageQuality: { current } }));
vi.mock("./reduce-image", () => ({
  withReducedImages: async (
    images: AttachmentMetadata[],
    mode: string,
    send: (items: AttachmentMetadata[]) => Promise<unknown>,
  ) => {
    expect(mode).toBe("low");
    return send(
      images.map((image) => ({
        ...image,
        storageKey: "small.webp",
        mimeType: "image/webp",
        fileName: "small.webp",
      })),
    );
  },
}));
vi.mock("@/i18n/i18next", () => ({ i18n: {} }));
vi.mock("./utils", () => ({ attachmentBytesToBase64: vi.fn() }));
const image: AttachmentMetadata = {
  id: "1",
  storageType: "native-file",
  storageKey: "source.png",
  mimeType: "image/png",
  createdAt: 1,
};
it("reads the converted copy for binary and inline sends but keeps the original available", async () => {
  const client = {
    isRelayed: false,
    getLastServerInfoMessage: () => ({ features: { uploadedImageAttachments: true } }),
    uploadFile: vi.fn(async () => ({
      requestId: "1",
      file: {
        type: "uploaded_file" as const,
        id: "upload_1",
        fileName: "small.webp",
        mimeType: "image/webp",
        size: 2,
        path: "/small.webp",
      },
      error: null,
    })),
  };
  await prepareImageAttachmentsForSend({ client, images: [image] });
  expect(client.uploadFile).toHaveBeenCalledWith({
    bytes: Uint8Array.of(12, 34),
    mimeType: "image/webp",
    fileName: "small.webp",
  });
  const legacy = { ...client, getLastServerInfoMessage: () => null };
  expect(await prepareImageAttachmentsForSend({ client: legacy, images: [image] })).toEqual({
    images: [{ data: "DCI=", mimeType: "image/webp" }],
  });
  expect(encodeBase64).toHaveBeenCalledWith({
    attachment: expect.objectContaining({ storageKey: "small.webp" }),
  });
  current.mockResolvedValueOnce("original");
  await prepareImageAttachmentsForSend({ client: legacy, images: [image] });
  expect(encodeBase64).toHaveBeenLastCalledWith({ attachment: image });
});
