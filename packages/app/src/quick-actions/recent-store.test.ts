import { expect, it, vi } from "vitest";
import { rememberVisit, useVisits, useSnippets } from "./recent-store";
import { visitKey } from "./recent-model";

const mocks = vi.hoisted(() => ({
  get: vi.fn(async () => null),
  save: vi.fn(async (_key: string, _value: string) => undefined),
  subscribe: vi.fn(),
  getState: vi.fn(),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: mocks.get, setItem: mocks.save },
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: mocks.getState, subscribe: mocks.subscribe },
}));
it("updates inactive chat previews on completion, without persisting text, polling, or reordering", async () => {
  vi.useFakeTimers();
  try {
    const a = { serverId: "host", workspaceId: "ws", agentId: "a" },
      b = { ...a, agentId: "b" };
    const fetch = vi.fn(async (agentId: string) => ({
      agentId,
      projection: "projected",
      entries: [
        {
          timestamp: new Date(20).toISOString(),
          item: { type: "assistant_message", text: "finished" },
        },
      ],
    }));
    const agent = {
      status: "running",
      turn: { phase: "running" },
      updatedAt: new Date(10),
      lastActivityAt: new Date(10),
    };
    const session = {
      client: { isConnected: true, fetchAgentTimeline: fetch },
      agents: new Map([
        ["a", agent],
        ["b", agent],
      ]),
      agentTimelineLatestRewind: new Map(),
      agentStreamTail: new Map([
        [
          "a",
          [{ kind: "user_message", text: "private", timestamp: new Date(2) }],
        ],
        [
          "b",
          [
            {
              kind: "assistant_message",
              text: "partial",
              timestamp: new Date(4),
            },
          ],
        ],
      ]),
    };
    const state = { sessions: { host: session } };
    mocks.getState.mockReturnValue(state);
    rememberVisit(a);
    rememberVisit(b);
    await vi.advanceTimersByTimeAsync(250);
    expect(useSnippets.getState()[visitKey(a)].sent?.text).toBe("private");
    expect(fetch).not.toHaveBeenCalled();
    const done = { ...session, agents: new Map(session.agents) };
    done.agents.set("a", { ...agent, status: "idle", turn: { phase: "idle" } });
    const next = { sessions: { host: done } };
    mocks.getState.mockReturnValue(next);
    const update = mocks.subscribe.mock.calls[0][0];
    update(next, state);
    await vi.advanceTimersByTimeAsync(250);
    expect(useSnippets.getState()[visitKey(a)].reply?.text).toBe("finished");
    expect(useVisits.getState()).toEqual([b, a]);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "a",
      expect.objectContaining({ limit: 24, wholeTurns: false })
    );
    expect(mocks.save.mock.calls.at(-1)?.[1]).toEqual(JSON.stringify([b, a]));
    const changed = { ...done, agentStreamTail: new Map(done.agentStreamTail) };
    changed.agentStreamTail.set("b", [
      { kind: "assistant_message", text: "live", timestamp: new Date(6) },
    ]);
    const latest = { sessions: { host: changed } };
    mocks.getState.mockReturnValue(latest);
    update(latest, next);
    await vi.advanceTimersByTimeAsync(12000);
    expect(useSnippets.getState()[visitKey(b)].reply?.text).toBe("live");
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
