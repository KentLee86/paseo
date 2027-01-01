// @vitest-environment jsdom
import { createStaticMeasuredWidthReader } from "@/hooks/use-measured-width";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatImageRowContext } from "@/agent-stream/image-gallery/context";
import type { AttachmentEntry } from "@/components/compact-attachments";
import { CompactMessageAttachments } from "./message-attachments";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/attachments/use-daemon-uploaded-image", () => ({ useDaemonUploadedImages: () => [] }));
vi.mock("@/components/compact-attachments", () => ({
  CompactAttachments: ({ entries }: { entries: AttachmentEntry[] }) =>
    entries.map(({ key, open }) => (
      <button type="button" key={key} onClick={open?.type === "call" ? open.run : undefined}>
        {key}
      </button>
    )),
}));
vi.mock("./attachment-lightbox", () => ({
  AttachmentLightbox: ({ gallery }: { gallery: { index: number; count: number } }) => (
    <span>
      {gallery.index + 1}/{gallery.count}
    </span>
  ),
}));

afterEach(cleanup);
const images = ["a", "b"].map((id) => ({
  id,
  storageType: "web-indexeddb" as const,
  storageKey: id,
  mimeType: "image/png",
  fileName: id + ".png",
  byteSize: 10,
  createdAt: 1,
}));
const strip = (
  <CompactMessageAttachments
    images={images}
    attachments={[]}
    room={createStaticMeasuredWidthReader(80)}
  />
);

function makeRowContext() {
  return { cursor: { epoch: "e", seq: 42 }, open: vi.fn() };
}

it("opens the selected compact entry at the original row cursor", () => {
  const context = makeRowContext();
  const { cursor, open } = context;
  const screen = render(
    <ChatImageRowContext.Provider value={context}>{strip}</ChatImageRowContext.Provider>,
  );
  fireEvent.click(screen.getByText("image:b"));
  expect(open).toHaveBeenCalledWith({
    cursor,
    identity: "b",
    label: "b.png",
    preview: { type: "attachment", metadata: images[1] },
  });
});

it("falls back to the message gallery when no chat timeline owns the strip", () => {
  const screen = render(strip);
  fireEvent.click(screen.getByText("image:b"));
  expect(screen.getByText("2/2")).toBeTruthy();
});
