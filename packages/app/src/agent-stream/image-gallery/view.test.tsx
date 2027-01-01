// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { ChatImageGallery } from "./view";

let failOnce = false;
const seen = new Set<string>();
const seenVariants: Array<string | undefined> = [];
let controls: { index: number; count: number; select: (i: number) => void };

vi.mock("@/components/attachment-lightbox", () => ({
  AttachmentLightbox: ({
    gallery,
    filmstrip,
  }: {
    gallery: typeof controls;
    filmstrip: ReactNode;
  }) => {
    controls = gallery;
    return filmstrip;
  },
}));
vi.mock("@/components/use-lightbox-preview", () => ({
  useLightboxPreview: (source: { uri: string } | null, options?: { variant?: string }) => {
    if (source) {
      seen.add(source.uri);
      seenVariants.push(options?.variant);
    }
    return { status: "loading" };
  },
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("lucide-react-native", () => ({ Image: () => null }));
vi.mock("./history", () => ({
  loadChatImageHistory: async ({ onEntries }: { onEntries: (entries: unknown[]) => void }) => {
    onEntries(
      Array.from({ length: 50 }, (_, seq) => ({
        cursor: { seq, epoch: "test" },
        identity: String(seq),
        source: { type: "markdown", source: "https://example.com/" + seq + ".png" },
        label: String(seq),
      })),
    );
    if (failOnce) {
      failOnce = false;
      throw new Error("timeout");
    }
  },
}));
afterEach(cleanup);

it("keeps the full count while only passing ten sources to the preview reader at a time", async () => {
  const view = render(
    <ChatImageGallery
      client={{} as DaemonClient}
      agentId="chat"
      serverId="server"
      workspaceRoot="/tmp"
      opened={{
        cursor: { seq: 49, epoch: "test" },
        identity: "49",
        preview: { type: "uri", uri: "https://example.com/49.png" },
      }}
      onClose={vi.fn()}
      onJump={vi.fn()}
    />,
  );
  await waitFor(() => expect(controls.count).toBe(50));
  expect(controls.index).toBe(49);
  expect(view.queryByTestId("chat-image-thumb-0")).toBeNull();
  expect(view.getByTestId("chat-image-thumb-48")).toBeTruthy();
  expect(view.getAllByTestId(/^chat-image-thumb-/)).toHaveLength(10);
  expect(seen.size).toBe(10);
  expect(seenVariants.length).toBeGreaterThan(0);
  expect(seenVariants.every((variant) => variant === "filmstrip")).toBe(true);
  act(() => controls.select(46));
  expect(seen.size).toBe(10);
  act(() => controls.select(45));
  expect(seen.size).toBe(20);
  act(() => controls.select(0));
  expect(seen.size).toBe(30);
  expect(seen.has("https://example.com/22.png")).toBe(false);
  expect(controls.count).toBe(50);
});

it("keeps previous photos navigable and retries a failed history request", async () => {
  failOnce = true;
  const view = render(
    <ChatImageGallery
      client={{} as DaemonClient}
      agentId="chat"
      serverId="server"
      workspaceRoot="/tmp"
      opened={{
        cursor: { seq: 49, epoch: "test" },
        identity: "49",
        preview: { type: "uri", uri: "https://example.com/49.png" },
      }}
      onClose={vi.fn()}
      onJump={vi.fn()}
    />,
  );
  const retry = await view.findByTestId("chat-image-retry");
  act(() => controls.select(48));
  expect(controls.index).toBe(48);
  fireEvent.click(retry);
  await waitFor(() => expect(view.queryByTestId("chat-image-retry")).toBeNull());
  expect(controls.index).toBe(48);
  expect(controls.count).toBe(50);
});
