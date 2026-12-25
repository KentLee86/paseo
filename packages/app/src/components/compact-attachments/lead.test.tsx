import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import { AttachmentLeadView } from "./lead";

const preview = vi.hoisted(() => vi.fn(() => ({ status: "loading" })));
vi.mock("@/attachments/use-attachment-preview-url", () => ({ useAttachmentPreviewUrl: preview }));
vi.mock("@/constants/platform", () => ({ isAndroid: true }));
vi.mock("react-native", () => ({ View: "div", Image: "img" }));
vi.mock("react-native-unistyles", () => ({ StyleSheet: { create: () => ({}) } }));
vi.mock("expo-image", () => ({ Image: "img" }));
afterEach(() => vi.unstubAllGlobals());

it("bypasses full Base64 previews before mounting a native file chip", () => {
  vi.stubGlobal("React", React);
  const metadata: AttachmentMetadata = {
    id: "p",
    storageType: "native-file",
    storageKey: "/cache/p.jpg",
    mimeType: "image/jpeg",
    fileName: "p.jpg",
    byteSize: 7492226,
    createdAt: 1,
  };
  const render = (file: AttachmentMetadata) =>
    renderToStaticMarkup(
      <AttachmentLeadView lead={{ type: "image", metadata: file }} size={18} radius={3} />,
    );
  render(metadata);
  render({ ...metadata, storageKey: "file:///cache/p.jpg" });
  expect(preview).not.toHaveBeenCalled();
  render({ ...metadata, storageType: "web-indexeddb", storageKey: "p" });
  expect(preview).toHaveBeenCalledOnce();
});
