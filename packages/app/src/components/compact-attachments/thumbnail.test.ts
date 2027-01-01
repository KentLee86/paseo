import { expect, it, vi } from "vitest";
import { requestThumbnail } from "./thumbnail";

const load = vi.hoisted(() => vi.fn());
vi.mock("expo-image", () => ({ Image: { loadAsync: load } }));

it("only decodes two thumbnails at once and skips removed items", async () => {
  const image = { width: 128, height: 96, release: vi.fn() };
  const show = vi.fn();
  load.mockResolvedValue(image);
  const dispose = Array.from({ length: 9 }, (_, i) => requestThumbnail("file:///" + i, show));
  expect(load).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledWith({ uri: "file:///0" }, { maxWidth: 128, maxHeight: 128 });
  dispose[0]!();
  dispose[8]!();
  await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(7));
  expect(load).toHaveBeenCalledTimes(8);
  expect(image.release).toHaveBeenCalledOnce();
  dispose.forEach((stop) => stop());
  expect(image.release).toHaveBeenCalledTimes(8);
});

it("keeps the placeholder for failed or oversized results and continues the queue", async () => {
  const show = vi.fn();
  const large = { width: 129, height: 96, release: vi.fn() };
  const small = { width: 1, height: 1, release: vi.fn() };
  load
    .mockReset()
    .mockRejectedValueOnce(new Error("missing"))
    .mockResolvedValueOnce(large)
    .mockResolvedValueOnce(small);
  const dispose = ["bad", "large", "small"].map((uri) => requestThumbnail(uri, show));
  await vi.waitFor(() => expect(show).toHaveBeenCalledWith(small));
  expect(show).toHaveBeenCalledOnce();
  expect(large.release).toHaveBeenCalledOnce();
  dispose.forEach((stop) => stop());
  expect(load).toHaveBeenCalledTimes(3);
});
