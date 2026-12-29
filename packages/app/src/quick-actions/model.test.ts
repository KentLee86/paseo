import { resolveQuickDirection } from "./direction";
import { describe, expect, it } from "vitest";
import { adjacentChatTab, createChatHistory } from "./history";
import {
  assign,
  bindingLabel,
  directions,
  phraseAt,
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
  it("upgrades 0.22 shortcuts without changing new IDs or phrase text", () => {
    const saved = {
      up: "paseo/workspace.tab.target.agent",
      left: "plugin-skill-favorites/insert.skill",
      right: "paseo.chat.forward",
      down: { phrase: "paseo/chat.back" },
      "up-left": "unknown/bad",
      "up-right": "paseo..bad",
    };
    expect(decodeBindings(JSON.stringify(saved))).toEqual({
      up: "paseo.workspace.tab.target.agent",
      left: "skill-favorites.insert.skill",
      right: "paseo.chat.forward",
      down: saved.down,
    });
  });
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
    expect(assign({ left: copyId }, "left", undefined)).toEqual({
      left: copyId,
    });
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

describe("custom quick phrases", () => {
  it("round-trips multiline text without changing existing action IDs", () => {
    const phrase = "  먼저 검토\n그다음 실행  ";
    const saved = decodeBindings(JSON.stringify(assign(defaults, "up-left", { phrase })));
    expect(saved).toEqual({ ...defaults, "up-left": { phrase } });
    expect(phraseAt(saved, directions.indexOf("up-left"))).toBe(phrase);
    expect(phraseAt(saved, undefined)).toBeNull();
    expect(phraseAt(saved, 0)).toBeNull();
    expect(
      bindingLabel({ phrase }, () => {
        throw Error("not an action");
      }),
    ).toBe("“먼저 검토 그다음 실행”");
  });
  it("allows independent edits even with identical text on two directions", () => {
    const both = assign(assign(defaults, "up", { phrase: "hello" }), "down", {
      phrase: "hello",
    });
    const changed = assign(both, "down", { phrase: "changed" });
    expect(changed.up).toEqual({ phrase: "hello" });
    expect(changed.down).toEqual({ phrase: "changed" });
    expect(assign(changed, "up", undefined).up).toBeUndefined();
    expect(assign(changed, "up", changed.right).right).toEqual({
      phrase: "hello",
    });
  });
  it("rejects invalid and blank phrases", () => {
    expect(assign(defaults, "up", { phrase: " \n " })).toBe(defaults);
    expect(decodeBindings(JSON.stringify({ up: { phrase: 1 }, right: { phrase: " " } }))).toBe(
      defaults,
    );
  });
});

it("keeps short drags inert and maps Mac gestures to the four Android defaults", () => {
  expect(resolveQuickDirection(31, 0)).toBeNull();
  const gestures = [
    [-32, 0],
    [32, 0],
    [0, -32],
    [0, 32],
  ];
  expect(gestures.map(([x, y]) => defaults[resolveQuickDirection(x, y)!])).toEqual([
    chatActions[0],
    chatActions[1],
    newAgent,
    copyId,
  ]);
});
