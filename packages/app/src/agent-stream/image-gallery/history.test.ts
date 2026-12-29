import type { FetchAgentTimelinePayload } from "@getpaseo/client/internal/daemon-client";
import { expect, it, vi } from "vitest";
import { loadChatImageHistory, type ChatImageEntry } from "./history";

const epoch = "epoch-1";
const cursor = (seq: number) => ({ epoch, seq });
type PageRow = FetchAgentTimelinePayload["entries"][number];

function row(seqStart: number, item: PageRow["item"], seqEnd = seqStart): PageRow {
  return {
    item,
    provider: "claude",
    timestamp: "2026-12-01T00:00:00.000Z",
    seqStart,
    seqEnd,
    sourceSeqRanges: [{ startSeq: seqStart, endSeq: seqEnd }],
    collapsed: [seqStart === seqEnd ? "identity" : "assistant_merge"],
  };
}

function reply(seq: number, text: string, end?: number) {
  return row(seq, { type: "assistant_message", text }, end);
}

function page(overrides: Partial<FetchAgentTimelinePayload> = {}): FetchAgentTimelinePayload {
  return {
    requestId: "request-1",
    agentId: "agent-1",
    agent: null,
    epoch,
    direction: "tail",
    projection: "projected",
    reset: false,
    staleCursor: false,
    gap: false,
    startCursor: cursor(20),
    endCursor: cursor(30),
    window: { minSeq: 1, maxSeq: 30, nextSeq: 31 },
    hasNewer: false,
    hasOlder: false,
    entries: [],
    error: null,
    ...overrides,
  };
}

function setup() {
  const fetchAgentTimeline =
    vi.fn<Parameters<typeof loadChatImageHistory>[0]["client"]["fetchAgentTimeline"]>();
  const onEntries = vi.fn<(entries: readonly ChatImageEntry[]) => void>();
  const isCurrent = vi.fn(() => true);
  const client = { fetchAgentTimeline };
  return {
    fetchAgentTimeline,
    onEntries,
    isCurrent,
    load: () =>
      loadChatImageHistory({
        client,
        agentId: "agent-1",
        epoch,
        workspaceRoot: "/workspace",
        isCurrent,
        onEntries,
      }),
  };
}

it("publishes one complete index in chat order without merging distinct rows", async () => {
  const h = setup();
  const upload = {
    id: "upload-1",
    path: "/uploads/a.png",
    fileName: "a.png",
    mimeType: "image/png",
    size: 144,
  };
  const recentReply = reply(
    22,
    "![Screenshot][shot] ![Duplicate](../shot.png) ![](https://example.com/a.png)\n\n[shot]: ../shot.png",
    29,
  );
  const requestRow = row(20, {
    type: "user_message",
    text: "![Not an attachment](prompt.png)",
    images: [upload, upload],
  });
  h.fetchAgentTimeline
    .mockResolvedValueOnce(page({ hasOlder: true, entries: [recentReply, requestRow] }))
    .mockResolvedValueOnce(
      page({
        direction: "before",
        startCursor: cursor(10),
        endCursor: cursor(19),
        hasOlder: true,
        entries: [row(12, { type: "reasoning", text: "![Ignore](reasoning.png)" })],
      }),
    )
    .mockResolvedValueOnce(
      page({
        direction: "before",
        startCursor: cursor(1),
        endCursor: cursor(12),
        entries: [
          reply(2, "![Previously](../shot.png) and `![Not really](code.png)`"),
          reply(10, "![Overlapping row](overlap.png)"),
        ],
      }),
    );

  await h.load();

  expect(h.fetchAgentTimeline).toHaveBeenCalledTimes(3);
  expect(h.fetchAgentTimeline).toHaveBeenNthCalledWith(
    1,
    "agent-1",
    expect.objectContaining({ direction: "tail", projection: "projected" }),
  );
  expect(h.fetchAgentTimeline).toHaveBeenNthCalledWith(
    2,
    "agent-1",
    expect.objectContaining({ direction: "before", projection: "projected", cursor: cursor(20) }),
  );
  expect(h.fetchAgentTimeline).toHaveBeenNthCalledWith(
    3,
    "agent-1",
    expect.objectContaining({ direction: "before", projection: "projected", cursor: cursor(10) }),
  );
  const latest = [
    {
      cursor: cursor(20),
      identity: upload.id,
      source: { type: "upload", image: { ...upload, storageType: "daemon-upload" } },
      label: "a.png",
    },
    {
      cursor: cursor(22),
      identity: "../shot.png",
      source: { type: "markdown", source: "../shot.png" },
      label: "Screenshot",
    },
    {
      cursor: cursor(22),
      identity: "https://example.com/a.png",
      source: { type: "markdown", source: "https://example.com/a.png" },
      label: "Image",
    },
  ];
  expect(h.onEntries.mock.calls.map(([entries]) => entries)).toEqual([
    [
      {
        cursor: cursor(2),
        identity: "../shot.png",
        source: { type: "markdown", source: "../shot.png" },
        label: "Previously",
      },
      ...latest,
    ],
  ]);
});

it("stops an in-flight older page from publishing after the active chat changes", async () => {
  const h = setup();
  const older = Promise.withResolvers<FetchAgentTimelinePayload>();
  const started = Promise.withResolvers<void>();
  h.fetchAgentTimeline
    .mockResolvedValueOnce(page({ hasOlder: true, entries: [reply(22, "![Recent](recent.png)")] }))
    .mockImplementationOnce(() => {
      started.resolve();
      return older.promise;
    });

  const loading = h.load();
  await started.promise;
  expect(h.onEntries).not.toHaveBeenCalled();
  h.isCurrent.mockReturnValue(false);
  older.resolve(
    page({
      direction: "before",
      startCursor: cursor(10),
      endCursor: cursor(19),
      entries: [reply(10, "![Old](old.png)")],
      hasOlder: true,
    }),
  );
  await loading;
  expect(h.onEntries).not.toHaveBeenCalled();
  expect(h.fetchAgentTimeline).toHaveBeenCalledTimes(2);
});

it.each<[string, Partial<FetchAgentTimelinePayload>]>([
  ["changed epoch", { epoch: "epoch-2" }],
  ["reset", { reset: true }],
  ["stale cursor", { staleCursor: true }],
  ["reported gap", { gap: true }],
  ["wrong cursor epoch", { endCursor: { epoch: "epoch-2", seq: 19 } }],
  ["missing cursor", { startCursor: null }],
  ["non-advancing cursor", { startCursor: cursor(20), endCursor: cursor(22) }],
  ["uncovered span", { endCursor: cursor(18) }],
])("does not publish or follow an older page with %s", async (_reason, overrides) => {
  const h = setup();
  h.fetchAgentTimeline.mockResolvedValueOnce(page({ hasOlder: true })).mockResolvedValueOnce(
    page({
      direction: "before",
      startCursor: cursor(10),
      endCursor: cursor(19),
      entries: [reply(11, "![Old](old.png)")],
      hasOlder: true,
      ...overrides,
    }),
  );

  await h.load();

  expect(h.onEntries).not.toHaveBeenCalled();
  expect(h.fetchAgentTimeline).toHaveBeenCalledTimes(2);
});

it("publishes an empty index for a chat without a timeline", async () => {
  const h = setup();
  h.fetchAgentTimeline.mockResolvedValueOnce(
    page({ startCursor: null, endCursor: null, window: { minSeq: 0, maxSeq: 0, nextSeq: 1 } }),
  );

  await h.load();

  expect(h.onEntries).toHaveBeenCalledExactlyOnceWith([]);
  expect(h.fetchAgentTimeline).toHaveBeenCalledTimes(1);
});

it("refreshes the tail but reuses completed older pages until the history changes", async () => {
  const h = setup();
  const tail = page({ hasOlder: true });
  h.fetchAgentTimeline.mockResolvedValueOnce(tail).mockResolvedValueOnce(page({
    direction: "before", startCursor: cursor(1), endCursor: cursor(19),
    entries: [reply(7, "![Old](old.png)")],
  })).mockResolvedValueOnce({ ...tail, entries: [reply(22, "![New](new.png)")] });
  await h.load();
  await h.load();
  expect(h.fetchAgentTimeline).toHaveBeenCalledTimes(3);
  expect(h.onEntries.mock.calls[1]![0].map(x => x.identity)).toEqual(["old.png", "new.png"]);
  h.fetchAgentTimeline.mockResolvedValueOnce({ ...tail, window: { ...tail.window, minSeq: 10 } })
    .mockResolvedValueOnce(page({ direction: "before", startCursor: cursor(10), endCursor: cursor(19) }));
  await h.load();
  expect(h.fetchAgentTimeline).toHaveBeenCalledTimes(5);
  expect(h.onEntries.mock.calls[2]![0]).toEqual([]);
});

it("exposes previous photos before the oldest request and retains them on a late failure", async () => {
  const h = setup();
  h.fetchAgentTimeline.mockResolvedValueOnce(page({ hasOlder: true, entries: [
    reply(22, "![previous](previous.png)"), reply(29, "![opened](opened.png)"),
  ] })).mockImplementationOnce(async () => {
    expect(h.onEntries.mock.calls[0]?.[0].map(e => e.identity)).toEqual(["previous.png", "opened.png"]);
    throw new Error("interrupted");
  });
  await expect(loadChatImageHistory({
    client: {fetchAgentTimeline: h.fetchAgentTimeline}, agentId: "agent-1", epoch,
    workspaceRoot: "/workspace", isCurrent: h.isCurrent, onEntries: h.onEntries, focusSeq: 29,
  })).rejects.toThrow("interrupted");
  expect(h.onEntries).toHaveBeenCalledTimes(1);
});

it("starts near an older selection even when recent pages have no photos", async () => {
  const h = setup();
  const older = page({ direction: "before", startCursor: cursor(1), endCursor: cursor(9),
    entries: [reply(4, "![earlier](earlier.png)"), reply(9, "![selected](selected.png)")] });
  h.fetchAgentTimeline.mockResolvedValueOnce(page({ hasOlder: true }))
    .mockResolvedValueOnce(older)
    .mockResolvedValueOnce({...older, endCursor: cursor(19)});
  await loadChatImageHistory({
    client: {fetchAgentTimeline: h.fetchAgentTimeline}, agentId: "agent-1", epoch,
    workspaceRoot: "/workspace", isCurrent: h.isCurrent, onEntries: h.onEntries, focusSeq: 9,
  });
  expect(h.fetchAgentTimeline.mock.calls[1]?.[1]).toMatchObject({cursor: cursor(10)});
  expect(h.onEntries.mock.calls.map(([rows]) => rows.length)).toEqual([2, 2]);
});

it("bounds each request and scans the remaining index in larger pages", async () => {
  const h = setup();
  h.fetchAgentTimeline.mockResolvedValueOnce(page({ hasOlder: true }))
    .mockResolvedValueOnce(page({ direction: "before", startCursor: cursor(1), endCursor: cursor(19) }));
  await h.load();
  expect(h.fetchAgentTimeline.mock.calls[0]?.[1]).toMatchObject({ timeout: 12000, limit: 40 });
  expect(h.fetchAgentTimeline.mock.calls[1]?.[1]).toMatchObject({ timeout: 12000, limit: 160 });
});
