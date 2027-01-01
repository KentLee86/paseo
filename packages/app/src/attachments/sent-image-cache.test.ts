import { expect, it, vi } from "vitest";
import { prepareImageAttachmentsForSend } from "./service";

const { save, pin, uploadFile, fast, read } = vi.hoisted(() => ({
  save: vi.fn(),
  pin: vi.fn(),
  fast: vi.fn(() => false),
  read: vi.fn(async () => Uint8Array.of(1, 2)),
  uploadFile: vi.fn(),
}));
vi.mock("@/polyfills/native-base64", () => ({ hasNativeUploadEncoder: fast }));
vi.mock("@/constants/platform", () => ({ isAndroid: true }));
vi.mock("./store", () => ({
  getAttachmentStore: async () => ({ save, readBytes: read }),
}));
vi.mock("./image-quality-preference", () => ({
  imageQuality: { current: async () => "original" },
}));
vi.mock("./gc-retention", () => ({
  retainAttachmentForGarbageCollection: () => () => {},
  retainPinnedUploadAttachmentId: pin,
}));
vi.mock("@/i18n/i18next", () => ({ i18n: {} }));
const file = {
  type: "uploaded_file",
  id: "upload",
  fileName: "photo.jpg",
  mimeType: "image/jpeg",
  size: 2,
  path: "/uploads/photo.jpg",
};
const client = {
  isRelayed: false,
  getLastServerInfoMessage: () => ({
    serverId: "qa",
    features: { uploadedImageAttachments: true },
  }),
  uploadFile,
};
const images = [
  {
    storageType: "native-file" as const,
    id: "local",
    fileName: file.fileName,
    mimeType: file.mimeType,
    storageKey: "/cache/photo.jpg",
    createdAt: 1,
  },
];
it("pins the file sent to this server only after a successful upload", async () => {
  uploadFile.mockResolvedValue({ file, error: null });
  save.mockResolvedValue({ byteSize: 2 });
  await prepareImageAttachmentsForSend({ client, images });
  expect(save).toHaveBeenCalledWith({
    id: "daemon-upload-qa-upload",
    source: { kind: "file_uri", uri: "/cache/photo.jpg" },
    fileName: "photo.jpg",
    mimeType: "image/jpeg",
  });
  expect(pin).toHaveBeenCalledWith("daemon-upload-qa-upload", 2);
  save.mockRejectedValueOnce(new Error("cache full"));
  await expect(prepareImageAttachmentsForSend({ client, images })).resolves.toMatchObject({
    attachments: [{ role: "image", id: "upload" }],
  });
  uploadFile.mockResolvedValueOnce({ file: null, error: "failed" });
  await expect(prepareImageAttachmentsForSend({ client, images })).rejects.toThrow("failed");
  expect(save).toHaveBeenCalledTimes(2);
  expect(pin).toHaveBeenCalledOnce();
});

it("uses two chunks per MiB on native Android only", async () => {
  uploadFile.mockResolvedValue({ file, error: null });
  for (const available of [false, true]) {
    fast.mockReturnValue(available);
    read.mockResolvedValueOnce(new Uint8Array(1024 * 1024));
    await prepareImageAttachmentsForSend({ client, images });
    expect(uploadFile.mock.lastCall?.[0].chunkSize).toBe(available ? 524288 : undefined);
  }
});
