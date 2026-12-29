// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Fragment, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { ChatImageGallery } from "./view";

const seen = new Set<string>();
let controls: { index: number; count: number; select: (i: number) => void };

vi.mock("@/components/attachment-lightbox", () => ({
  AttachmentLightbox: ({ gallery, filmstrip }: { gallery: typeof controls; filmstrip: ReactNode }) => {
    controls = gallery;
    return filmstrip;
  },
}));
vi.mock("@/components/use-lightbox-preview", () => ({
  useLightboxPreview: (source: { uri: string } | null) => {
    if (source) seen.add(source.uri);
    return { status: "loading" };
  },
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("lucide-react-native", () => ({ Image: () => null }));
vi.mock("react-native", async (original) => ({
  ...(await original<typeof import("react-native")>()),
  // Mount every cell to prove virtualization isn't what limits reads.
  FlatList: ({ data, renderItem }: {
    data: unknown[];
    renderItem: (entry: { item: unknown; index: number }) => ReactNode;
  }) => data.map((item, index) => <Fragment key={index}>{renderItem({ item, index })}</Fragment>),
}));
vi.mock("./history", () => ({
  loadChatImageHistory: async ({ onEntries }: { onEntries: (entries: unknown[]) => void }) => {
    onEntries(Array.from({ length: 50 }, (_, seq) => ({
      cursor: { seq, epoch: "test" },
      identity: String(seq),
      source: { type: "markdown", source: "https://example.com/" + seq + ".png" },
      label: String(seq),
    })));
  },
}));
afterEach(cleanup);

it("keeps the full count while only passing ten sources to the preview reader at a time", async () => {
  render(<ChatImageGallery client={{} as DaemonClient} agentId="chat" serverId="server"
    workspaceRoot="/tmp" opened={{ cursor: { seq: 49, epoch: "test" }, identity: "49",
      preview: { type: "uri", uri: "https://example.com/49.png" } }}
    onClose={vi.fn()} onJump={vi.fn()} />);
  await waitFor(() => expect(controls.count).toBe(50));
  expect(controls.index).toBe(49);
  expect(seen.size).toBe(10);
  act(() => controls.select(46));
  expect(seen.size).toBe(10);
  act(() => controls.select(45));
  expect(seen.size).toBe(20);
  act(() => controls.select(0));
  expect(seen.size).toBe(30);
  expect(seen.has("https://example.com/22.png")).toBe(false);
  expect(controls.count).toBe(50);
});
