import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StatusItem, StatusSnapshot } from "../summary";
import {
  MAX_BODY_BYTES,
  encodeHostSummary,
  hostSummaryContentKey,
  toHostSummary,
  utf8Length,
  type HostSummaryMeta,
  type HostSummaryV1,
} from "./host-summary";

// Shared with HostSummaryTest.kt. Read only: the native side owns these files.
function fixture(name: string): unknown {
  const url = new URL(
    `../../../modules/paseo-live-status/android/src/test/resources/fixtures/${name}.json`,
    import.meta.url,
  );
  return JSON.parse(readFileSync(url, "utf8"));
}

const SID = "srv_test1";
const META: HostSummaryMeta = {
  sid: SID,
  boot: "b1",
  seq: 3,
  at: 1797800000000,
  hb: false,
  h: "gtr9",
};

function item(overrides: Partial<StatusItem>): StatusItem {
  return {
    serverId: SID,
    agentId: "agent",
    group: "running",
    kind: "running",
    title: "title",
    project: "project",
    detail: "detail",
    host: "gtr9",
    since: 1797799600000,
    ...overrides,
  };
}

function snapshot(
  items: StatusItem[],
  counts = { decision: 0, review: 0, running: 0 },
): StatusSnapshot {
  return {
    v: 1,
    updatedAt: 1797800000000,
    hosts: { total: 1, online: 1 },
    counts,
    items,
  };
}

const BASIC_ITEMS: StatusItem[] = [
  item({
    agentId: "agent-d1",
    group: "decision",
    kind: "question",
    title: "배포 스크립트 정리",
    project: "paseo-patch",
    detail: "질문: 지금 배포할까요?",
    since: 1797799900000,
  }),
  item({
    agentId: "agent-r1",
    group: "review",
    kind: "finished",
    title: "이미지 갤러리 프로파일링",
    project: "small-jobs",
    detail: "완료",
    since: 1797799800000,
  }),
  item({
    agentId: "agent-r2",
    group: "review",
    kind: "error",
    title: "빌드 캐시 정리",
    project: "small-jobs",
    detail: "오류로 중단",
    since: 1797799700000,
  }),
  item({
    agentId: "agent-n1",
    group: "running",
    kind: "running",
    title: "POC 진행 중",
    project: "phone-push-qa",
    detail: "실행 중",
    since: 1797799600000,
  }),
];

const BASIC_COUNTS = { decision: 1, review: 2, running: 1 };

function manyItems(count: number): StatusItem[] {
  return Array.from({ length: count }, (_, index) => item({ agentId: `agent-${index}` }));
}

describe("toHostSummary", () => {
  it("matches the shared basic fixture", () => {
    const summary = toHostSummary(snapshot(BASIC_ITEMS, BASIC_COUNTS), META);
    expect(summary).toEqual(fixture("push-host-basic"));
  });

  it("matches the shared heartbeat fixture", () => {
    const summary = toHostSummary(snapshot([]), {
      ...META,
      seq: 4,
      at: 1797800600000,
      hb: true,
    });
    expect(summary).toEqual(fixture("push-host-heartbeat"));
  });

  it("matches the shared off fixture", () => {
    const summary = toHostSummary(snapshot(BASIC_ITEMS, BASIC_COUNTS), {
      ...META,
      seq: 5,
      off: true,
    });
    expect(summary).toEqual(fixture("push-host-off"));
  });

  it("keeps eight items and the full counts", () => {
    const summary = toHostSummary(
      snapshot(manyItems(12), { decision: 0, review: 0, running: 12 }),
      META,
    );
    expect(summary.i).toHaveLength(8);
    expect(summary.c).toEqual([0, 0, 12]);
  });

  it("takes the counts of its own host from hostList", () => {
    const base = snapshot(BASIC_ITEMS, { decision: 3, review: 2, running: 1 });
    const summary = toHostSummary(
      {
        ...base,
        hostList: [
          {
            serverId: "srv_other",
            label: "other",
            online: true,
            counts: { decision: 2, review: 0, running: 0 },
          },
          { serverId: SID, label: "gtr9", online: true, counts: BASIC_COUNTS },
        ],
      },
      META,
    );
    expect(summary.c).toEqual([1, 2, 1]);
  });

  it("drops items of another server", () => {
    const items = [item({ agentId: "mine" }), item({ agentId: "theirs", serverId: "srv_other" })];
    const summary = toHostSummary(snapshot(items), META);
    expect(summary.i.map((entry) => entry.a)).toEqual(["mine"]);
  });

  it("omits off unless the publisher is leaving", () => {
    expect("off" in toHostSummary(snapshot([]), META)).toBe(false);
    expect("off" in toHostSummary(snapshot([]), { ...META, off: false })).toBe(false);
  });

  it("returns an empty summary for an empty snapshot", () => {
    const summary = toHostSummary(snapshot([]), META);
    expect(summary.i).toEqual([]);
    expect(summary.c).toEqual([0, 0, 0]);
    expect(utf8Length(encodeHostSummary(summary))).toBeLessThan(300);
  });
});

describe("encodeHostSummary", () => {
  it("clips strings and drops items from the end to fit the body budget", () => {
    // Agent ids are UUIDs; with them, eight worst-case Korean items no longer fit.
    const items = Array.from({ length: 8 }, (_, index) =>
      item({
        agentId: `${index}`.padStart(36, "0"),
        title: "가".repeat(60),
        project: "나".repeat(32),
        detail: "다".repeat(80),
      }),
    );
    const summary = toHostSummary(snapshot(items, { decision: 0, review: 0, running: 8 }), META);
    expect([...summary.i[0].ti]).toHaveLength(40);
    expect([...summary.i[0].p]).toHaveLength(24);
    expect([...summary.i[0].d]).toHaveLength(60);
    expect(summary.i[0].ti.endsWith("…")).toBe(true);

    const body = encodeHostSummary(summary);
    expect(utf8Length(body)).toBeLessThanOrEqual(MAX_BODY_BYTES);
    const decoded: HostSummaryV1 = JSON.parse(body);
    expect(decoded.i.length).toBeGreaterThan(0);
    expect(decoded.i.length).toBeLessThan(8);
    expect(decoded.i).toEqual(summary.i.slice(0, decoded.i.length));
    expect(decoded.c).toEqual([0, 0, 8]);
  });

  it("round-trips quotes, backslashes and emoji and counts emoji as four bytes", () => {
    const title = 'say "hi" \\ 🚀';
    const summary = toHostSummary(snapshot([item({ title })]), META);
    const decoded: HostSummaryV1 = JSON.parse(encodeHostSummary(summary));
    expect(decoded.i[0].ti).toBe(title);
    expect(utf8Length("🚀")).toBe(4);
  });

  it("throws when the envelope alone does not fit", () => {
    expect(() => encodeHostSummary(toHostSummary(snapshot([]), META), 100)).toThrow(RangeError);
  });
});

describe("hostSummaryContentKey", () => {
  const summary = toHostSummary(snapshot(BASIC_ITEMS, BASIC_COUNTS), META);

  it("ignores seq, at and hb", () => {
    const later = toHostSummary(snapshot(BASIC_ITEMS, BASIC_COUNTS), {
      ...META,
      seq: 9,
      at: META.at + 1000,
      hb: true,
    });
    expect(hostSummaryContentKey(later)).toBe(hostSummaryContentKey(summary));
  });

  it("changes when off is set or items reorder", () => {
    const leaving = toHostSummary(snapshot(BASIC_ITEMS, BASIC_COUNTS), { ...META, off: true });
    const reordered = toHostSummary(snapshot(BASIC_ITEMS.toReversed(), BASIC_COUNTS), META);
    expect(hostSummaryContentKey(leaving)).not.toBe(hostSummaryContentKey(summary));
    expect(hostSummaryContentKey(reordered)).not.toBe(hostSummaryContentKey(summary));
  });
});
