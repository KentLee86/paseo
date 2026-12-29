import { describe, it, expect, vi, beforeEach } from "vitest";
import { createQualityPreference, fitImage } from "./image-quality";
import type { AttachmentMetadata } from "./types";
import { withReducedImages } from "./reduce-image";

const mocks = vi.hoisted(() => ({
  resize: vi.fn(),
  remove: vi.fn(),
  release: vi.fn(),
  save: vi.fn(async () => ({ uri: "file:///tmp/preview.webp" })),
}));
vi.mock("react-native", () => ({
  Image: { getSize: async () => ({ width: 2400, height: 1800 }) },
}));
vi.mock("expo-file-system", () => ({
  File: class {
    size = 12000;
    delete = mocks.remove;
  },
}));
vi.mock("./utils", () => ({ pathToFileUri: (s: string) => s }));
vi.mock("expo-image-manipulator", () => ({
  SaveFormat: { WEBP: "webp" },
  ImageManipulator: {
    manipulate: () => ({
      resize: mocks.resize,
      release: mocks.release,
      renderAsync: async () => ({ saveAsync: mocks.save, release: mocks.release }),
    }),
  },
}));

const photo: AttachmentMetadata = {
  id: "sample",
  mimeType: "image/png",
  fileName: "photo.a.png",
  storageKey: "file:///original.png",
  byteSize: 200000,
  storageType: "native-file",
  createdAt: 1,
};
beforeEach(() => vi.clearAllMocks());
describe("image quality", () => {
  it("remembers the most recent choice across app launches", async () => {
    let value: string | null = null;
    const storage = {
      getItem: async () => value,
      setItem: async (_key: string, v: string) => {
        value = v;
      },
    };
    const pref = createQualityPreference(storage);
    expect(await pref.current()).toBe("standard");
    await Promise.all([pref.select("low"), pref.select("original")]);
    expect(await createQualityPreference(storage).current()).toBe("original");
  });
  it("keeps a new choice over a late read", async () => {
    const pref = createQualityPreference({
      getItem: async () => "original",
      setItem: async () => {},
    });
    const loading = pref.load();
    await pref.select("low");
    await loading;
    expect(await pref.current()).toBe("low");
  });
  it("never upscales and constrains portrait images by height", () => {
    expect(fitImage(400, 600, 960)).toBeNull();
    expect(fitImage(1080, 2400, 960)).toEqual({ height: 960 });
  });
  it.each([
    ["low", 960, 0.65],
    ["standard", 1600, 0.84],
  ] as const)("creates smaller %s copies and cleans them after send", async (mode, edge, q) => {
    const original = { ...photo };
    await withReducedImages([photo, photo], mode, async (images) => {
      expect(images).toHaveLength(2);
      expect(images[0]).toMatchObject({
        fileName: "photo.a.webp",
        mimeType: "image/webp",
        byteSize: 12000,
        storageKey: "file:///tmp/preview.webp",
      });
      expect(mocks.remove).not.toHaveBeenCalled();
    });
    expect(mocks.resize).toHaveBeenCalledWith({ width: edge });
    expect(mocks.save).toHaveBeenCalledWith({ format: "webp", compress: q });
    expect(mocks.remove).toHaveBeenCalledTimes(2);
    expect(photo).toEqual(original);
  });
  it("keeps originals and GIFs untouched", async () => {
    const gif = { ...photo, mimeType: "image/gif" };
    expect(await withReducedImages([photo], "original", async (a) => a[0])).toBe(photo);
    expect(await withReducedImages([gif], "low", async (a) => a[0])).toBe(gif);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("does not inflate the payload and releases resources on failures", async () => {
    const small = { ...photo, byteSize: 5000 };
    expect(await withReducedImages([small], "low", async (a) => a[0])).toBe(small);
    mocks.save.mockRejectedValueOnce(new Error("unsupported"));
    expect(await withReducedImages([photo], "standard", async (a) => a[0])).toBe(photo);
    await expect(
      withReducedImages([photo], "low", async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
    expect(mocks.remove).toHaveBeenCalledTimes(2);
    expect(mocks.release).toHaveBeenCalledTimes(6);
  });
});
