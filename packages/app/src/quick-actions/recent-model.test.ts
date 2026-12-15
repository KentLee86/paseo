import { describe, it, expect } from "vitest";
import {
  combineVisits,
  restoreVisits,
  recentInset,
  scrollArrowPosition,
  chatTailClearance,
  recentIndex,
  recentMessageTime,
  recentPreviewRadius,
  localSnippets,
  mergeSnippets,
  line,
} from "./recent-model";
import type { StreamItem } from "@/types/stream";
const visit = (agentId: string, serverId = "host") => ({
  serverId,
  workspaceId: "ws",
  agentId,
});
describe("recent chat picker", () => {
  it("shows readable link and image labels without the attached file path", () => {
    expect(line("**결과** [요약](file:///tmp/a) ![도면](/tmp/b.png)", 1).text).toBe(
      "결과 요약 ▧ 도면",
    );
    expect(line("![image](data:image/png;base64," + "x".repeat(2000) + ")", 1).text).toBe(
      "▧ image",
    );
  });
  it("puts a revisit first, retaining other hosts and removing duplicates", () => {
    const a = visit("a"),
      b = visit("b"),
      c = visit("a", "other");
    expect(combineVisits([a], [b, c, a])).toEqual([a, b, c]);
    expect(
      combineVisits(
        [],
        Array.from({ length: 40 }, (_, n) => visit(String(n))),
      ),
    ).toHaveLength(30);
  });
  it("restores only valid IDs, not cached message text", () => {
    expect(restoreVisits("{")).toEqual([]);
    expect(
      restoreVisits(
        JSON.stringify([null, { ...visit("x"), text: "secret" }, visit("x"), visit("")]),
      ),
    ).toEqual([visit("x")]);
  });
  it("keeps the latest prompt and reply independent, with image-only prompts", () => {
    const items: StreamItem[] = [
      { kind: "user_message", id: "q", text: "first", timestamp: new Date(0) },
      {
        kind: "assistant_message",
        id: "a",
        text: "first\n reply",
        timestamp: new Date(2),
      },
      { kind: "user_message", id: "i", text: "", timestamp: new Date(3) },
    ];
    const prev = localSnippets(items);
    expect(prev).toEqual({ sent: line("", 3), reply: line("first reply", 2) });
    expect(mergeSnippets(prev, { reply: line("old", 1) })).toBe(prev);
    expect(mergeSnippets(prev, { reply: line("streamed", 2) }).reply?.text).toBe("streamed");
    expect(Array.from(line("😀".repeat(130), 2).text)).toHaveLength(120);
  });
  it("steps through a frozen list and returns to the starting chat to cancel", () => {
    expect([0, -35, -36, -72, -200, 0, 90].map((y) => recentIndex(y, 3))).toEqual([
      0, 0, 1, 2, 2, 0, 0,
    ]);
  });
  it.each([200, 216, 280, 320, 360, 375, 376, 382, 640])(
    "leaves room for quick actions and the scroll arrow at %i dp",
    (width) => {
      expect(recentInset).toBe(54);
      const { right, lift } = scrollArrowPosition(width);
      const arrowCenter = (width - right) / 2;
      expect(arrowCenter).toBeGreaterThanOrEqual(24);
      expect(lift >= 56 || arrowCenter + 24 + 8 <= width - 12 - recentInset - 42).toBe(true);
    },
  );
});

describe("recent chat metadata", () => {
  it("displays the newest actual message timestamp in local time", () => {
    const now = new Date(2026, 11, 13, 17);
    const sent = line("prompt", new Date(2026, 11, 13, 9, 5).getTime());
    const reply = line("response", new Date(2026, 11, 13, 9, 12).getTime());
    expect(recentMessageTime({ sent, reply }, now)).toBe("09:12");
    expect(
      recentMessageTime({ sent, reply: line("old", new Date(2026, 11, 12).getTime()) }, now),
    ).toBe("09:05");
    expect(recentMessageTime({ sent: line("", new Date(2026, 10, 8, 7, 30).getTime()) }, now)).toBe(
      "11.08 07:30",
    );
    expect(recentMessageTime({ reply: line("", new Date(2025, 10, 8).getTime()) }, now)).toBe(
      "2025.11.08",
    );
    expect(recentMessageTime(undefined, now)).toBeNull();
    expect(recentMessageTime({ sent: line("", NaN) }, now)).toBeNull();
  });
  it("keeps just the selected chat when adjacent cards could clip", () => {
    expect(recentPreviewRadius(410, 1)).toBe(0);
    expect(recentPreviewRadius(500, 1)).toBe(1);
    expect(recentPreviewRadius(500, 1.4)).toBe(0);
  });
});

describe("chatTailClearance", () => {
  it("keeps the last row above the control row without shrinking larger gaps", () => {
    expect(chatTailClearance(56, 48)).toBe(102);
    expect(chatTailClearance(180, 48)).toBe(180);
  });
});

it("avoids the center scroll arrow when the outline is present", () => {
  expect(scrollArrowPosition(375, 54).lift).toBe(56);
  expect(scrollArrowPosition(388, 54).lift).toBe(0);
});
