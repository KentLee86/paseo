import { describe, expect, it } from "vitest";
import { adjacentChatTab, createChatHistory } from "./history";
import {
  assign,
  chatActions,
  copyId,
  decodeBindings,
  defaults,
  filterChoices,
  newAgent,
} from "./model";

const visit = (agentId: string, serverId = "one") => ({
  agentId,
  serverId,
  workspaceId: "ws-" + agentId,
});
describe("chat visits", () => {
  it("navigates repeated visits across hosts without appending a visit on back and forward", () => {
    const history = createChatHistory();
    const a = visit("a"),
      b = visit("b"),
      c = visit("a", "two");
    for (const item of [a, b, b, c]) history.record(item);
    expect(history.move(1)).toBeNull();
    expect(history.move(-1)).toEqual(b);
    history.record(b);
    expect(history.move(-1)).toEqual(a);
    expect(history.move(-1)).toBeNull();
    history.record(a);
    expect(history.move(1)).toEqual(b);
    expect(history.move(1)).toEqual(c);
    expect(history.move(1)).toBeNull();
  });
  it("truncates forward history on a different visit and skips unavailable chats", () => {
    const h = createChatHistory(3);
    for (const id of ["a", "b", "c", "d"]) h.record(visit(id));
    expect(h.move(-1, (item) => item.agentId !== "c")).toEqual(visit("b"));
    expect(h.move(-1)).toBeNull();
    h.record(visit("e"));
    expect(h.move(1)).toBeNull();
    expect(h.move(-1)).toEqual(visit("b"));
  });
  it("navigates chat tabs separately from files and drafts", () => {
    const tabs = ["agent", "file", "draft", "agent", "terminal"].map((kind, i) => ({
      tabId: String(i),
      target: { kind },
    }));
    expect(adjacentChatTab(tabs, "0", 1)).toBe("3");
    expect(adjacentChatTab(tabs, "0", -1)).toBe("3");
    expect(adjacentChatTab(tabs.slice(0, 3), "0", 1)).toBeNull();
  });
});
describe("direction assignment", () => {
  it("defaults to new, back, forward and copy, swaps and persists", () => {
    expect(defaults).toEqual({
      up: newAgent,
      left: chatActions[0],
      right: chatActions[1],
      down: copyId,
    });
    const next = assign(defaults, "up", copyId);
    expect(decodeBindings(JSON.stringify(next))).toEqual({
      ...defaults,
      down: newAgent,
      up: copyId,
    });
    expect(decodeBindings("{")).toBe(defaults);
    expect(decodeBindings('{"down":false}')).toBe(defaults);
  });
  it("moves actions to diagonals and preserves a way to open the menu", () => {
    const next = assign(defaults, "up-left", newAgent);
    expect(next.up).toBeUndefined();
    expect(next["up-left"]).toBe(newAgent);
    expect(assign(next, "down", undefined).down).toBeUndefined();
    expect(assign({ left: copyId }, "left", undefined)).toEqual({ left: copyId });
  });
  it("matches fuzzy English, Korean, and action ids", () => {
    const list = [
      { id: copyId, title: "Copy agent id", label: "에이전트 ID 복사" },
      { id: newAgent, title: "New agent", label: "새 에이전트" },
    ];
    for (const query of ["cpy id", "에전 복", "tab.copy", "복사"])
      expect(filterChoices(list, query)).toEqual(list.slice(0, 1));
    expect(filterChoices(list, "zzno")).toEqual([]);
  });
});
