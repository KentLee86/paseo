import { describe, expect, it } from "vitest";
import type { StatusItem, StatusSnapshot } from "../summary";
import { MAX_BODY_BYTES, utf8Length, type HostSummaryV1 } from "./host-summary";
import {
  createHostPublisher,
  fnv1a32,
  type HostPublisherDeps,
  type PublisherClock,
  type PublisherLogEvent,
} from "./publisher";

const SID = "srv_test1";

interface Timer {
  at: number;
  fn: () => void;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

class FakeClock implements PublisherClock {
  time = 0;
  private nextId = 1;
  private readonly timers = new Map<number, Timer>();

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { at: this.time + ms, fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") this.timers.delete(handle);
  }

  pendingCount(): number {
    return this.timers.size;
  }

  /** Runs due timers in order, letting promises settle after each one. */
  async advanceTo(target: number): Promise<void> {
    await settle();
    for (;;) {
      let nextId: number | null = null;
      let next: Timer | null = null;
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && (next === null || timer.at < next.at)) {
          nextId = id;
          next = timer;
        }
      }
      if (nextId === null || next === null) break;
      this.timers.delete(nextId);
      this.time = next.at;
      next.fn();
      await settle();
    }
    this.time = target;
    await settle();
  }
}

interface Sent {
  at: number;
  summary: HostSummaryV1;
  bytes: number;
}

function item(agentId: string, overrides: Partial<StatusItem> = {}): StatusItem {
  return {
    serverId: SID,
    agentId,
    group: "running",
    kind: "running",
    title: `Task ${agentId}`,
    project: "paseo",
    detail: "실행 중",
    host: "gtr9",
    since: 1000,
    ...overrides,
  };
}

function snapshotOf(items: StatusItem[]): StatusSnapshot {
  return {
    v: 1,
    updatedAt: 0,
    hosts: { total: 1, online: 1 },
    counts: { decision: 0, review: 0, running: items.length },
    items,
  };
}

function setup(overrides: Partial<HostPublisherDeps> = {}) {
  const clock = new FakeClock();
  const sent: Sent[] = [];
  const logs: PublisherLogEvent[] = [];
  let state: StatusSnapshot | null = snapshotOf([item("a1")]);
  let failNext = 0;
  const rejections: Error[] = [];
  const attempts: number[] = [];
  const publisher = createHostPublisher({
    serverId: SID,
    boot: "b1",
    hostLabel: "gtr9",
    collect: () => state,
    send: async (body) => {
      attempts.push(clock.now());
      const rejection = rejections.shift();
      if (rejection) throw rejection;
      if (failNext > 0) {
        failNext -= 1;
        throw new Error("ntfy 503");
      }
      sent.push({ at: clock.now(), summary: JSON.parse(body), bytes: utf8Length(body) });
    },
    clock,
    log: (event) => logs.push(event),
    ...overrides,
  });
  return {
    clock,
    sent,
    logs,
    attempts,
    publisher,
    setState(next: StatusSnapshot | null) {
      state = next;
    },
    failTimes(count: number) {
      failNext = count;
    },
    /** The next sends reject with these HTTP answers, in order. */
    answer(...answers: { status: number; retryAfterMs?: number }[]) {
      for (const { status, retryAfterMs } of answers) {
        rejections.push(
          Object.assign(new Error(`ntfy answered ${status}`), { status, retryAfterMs }),
        );
      }
    },
  };
}

describe("createHostPublisher", () => {
  it("publishes once right after start", async () => {
    const { clock, sent, publisher } = setup();
    publisher.start();
    await clock.advanceTo(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].summary).toMatchObject({
      seq: 1,
      hb: false,
      at: 0,
      sid: SID,
      boot: "b1",
      h: "gtr9",
    });
    expect(sent[0].summary.i.map((entry) => entry.a)).toEqual(["a1"]);
  });

  it("batches changes into one publish of the latest state two seconds after the first", async () => {
    const { clock, sent, publisher, setState } = setup();
    publisher.start();
    await clock.advanceTo(0);
    publisher.notifyChange();
    await clock.advanceTo(500);
    setState(snapshotOf([item("a1"), item("a2")]));
    publisher.notifyChange();
    await clock.advanceTo(1500);
    setState(snapshotOf([item("a1"), item("a2"), item("a3")]));
    publisher.notifyChange();
    await clock.advanceTo(5000);
    expect(sent.map((entry) => entry.at)).toEqual([0, 2000]);
    expect(sent[1].summary.i.map((entry) => entry.a)).toEqual(["a1", "a2", "a3"]);
    expect(sent[1].summary.seq).toBe(2);
  });

  it("skips a batch whose state went back to what was published", async () => {
    const { clock, sent, logs, publisher, setState } = setup();
    publisher.start();
    await clock.advanceTo(0);
    setState(snapshotOf([item("a1"), item("a2")]));
    publisher.notifyChange();
    await clock.advanceTo(1000);
    setState(snapshotOf([item("a1")]));
    await clock.advanceTo(5000);
    expect(sent).toHaveLength(1);
    expect(logs.at(-1)).toMatchObject({ ev: "skip", reason: "unchanged", at: 2000 });
  });

  it("sends a heartbeat after ten quiet minutes and restarts it after a change", async () => {
    const { clock, sent, publisher, setState } = setup();
    publisher.start();
    await clock.advanceTo(1_200_000);
    expect(sent.map((entry) => [entry.at, entry.summary.hb])).toEqual([
      [0, false],
      [600_000, true],
      [1_200_000, true],
    ]);

    await clock.advanceTo(1_498_000);
    setState(snapshotOf([item("a2")]));
    publisher.notifyChange();
    await clock.advanceTo(2_200_000);
    expect(sent.slice(3).map((entry) => [entry.at, entry.summary.hb])).toEqual([
      [1_500_000, false],
      [2_100_000, true],
    ]);
  });

  it("sends a heartbeat that finds new content as a change", async () => {
    const { clock, sent, publisher, setState } = setup();
    publisher.start();
    await clock.advanceTo(0);
    setState(snapshotOf([]));
    await clock.advanceTo(600_000);
    expect(sent[1]).toMatchObject({ at: 600_000, summary: { hb: false, i: [] } });
  });

  it("retries with backoff, the latest state and a new seq each time", async () => {
    const { clock, sent, attempts, publisher, setState, failTimes } = setup();
    failTimes(3);
    publisher.start();
    await clock.advanceTo(1000);
    setState(snapshotOf([item("a2")]));
    await clock.advanceTo(20_000);
    expect(attempts).toEqual([0, 2000, 7000]);
    expect(publisher.stats()).toEqual({ seq: 3, published: 0, failures: 3, lastPublishedAt: 0 });

    await clock.advanceTo(22_000);
    expect(attempts.at(-1)).toBe(22_000);
    expect(sent).toHaveLength(1);
    expect(sent[0].summary).toMatchObject({ seq: 4, at: 22_000, hb: false });
    expect(sent[0].summary.i.map((entry) => entry.a)).toEqual(["a2"]);
    expect(publisher.stats()).toEqual({
      seq: 4,
      published: 1,
      failures: 3,
      lastPublishedAt: 22_000,
    });

    // A success starts the backoff over.
    failTimes(1);
    setState(snapshotOf([item("a3")]));
    publisher.notifyChange();
    await clock.advanceTo(26_000);
    expect(attempts.slice(-2)).toEqual([24_000, 26_000]);
    expect(sent.at(-1)?.summary.seq).toBe(6);
  });

  it("keeps retrying a heartbeat even when nothing changed", async () => {
    const { clock, sent, attempts, publisher, failTimes } = setup();
    publisher.start();
    await clock.advanceTo(0);
    failTimes(1);
    await clock.advanceTo(602_000);
    expect(attempts).toEqual([0, 600_000, 602_000]);
    expect(sent.at(-1)?.summary).toMatchObject({ at: 602_000, hb: true });
  });

  // A wrong token fails every request, and ntfy counts each failure against the address's auth
  // budget, which every nalke-push app behind the same proxy shares.
  it.each([401, 403])(
    "stops after a %i and sends the latest state once ten minutes later",
    async (status) => {
      const { clock, sent, attempts, logs, publisher, setState, answer } = setup();
      answer({ status });
      publisher.start();
      for (const [at, agent] of [
        [1000, "a2"],
        [30_000, "a3"],
        [300_000, "a4"],
      ] as const) {
        await clock.advanceTo(at);
        setState(snapshotOf([item(agent)]));
        publisher.notifyChange();
      }
      await clock.advanceTo(599_999);
      expect(attempts).toEqual([0]);
      expect(logs).toContainEqual(expect.objectContaining({ ev: "hold", delayMs: 600_000 }));

      await clock.advanceTo(700_000);
      expect(attempts).toEqual([0, 600_000]);
      expect(sent).toHaveLength(1);
      expect(sent[0].summary.i.map((entry) => entry.a)).toEqual(["a4"]);
    },
  );

  it("holds another ten minutes when the token is still refused", async () => {
    const { clock, attempts, publisher, answer } = setup();
    answer({ status: 401 }, { status: 401 });
    publisher.start();
    await clock.advanceTo(1_300_000);
    expect(attempts).toEqual([0, 600_000, 1_200_000]);
  });

  it("follows Retry-After on a 429 and holds changes until then", async () => {
    const { clock, attempts, publisher, setState, answer } = setup();
    answer({ status: 429, retryAfterMs: 90_000 });
    publisher.start();
    await clock.advanceTo(1000);
    setState(snapshotOf([item("a2")]));
    publisher.notifyChange();
    await clock.advanceTo(200_000);
    expect(attempts).toEqual([0, 90_000]);
  });

  it("rests at least a minute on a 429 without Retry-After", async () => {
    const { clock, attempts, publisher, answer } = setup();
    answer({ status: 429 });
    publisher.start();
    await clock.advanceTo(59_999);
    expect(attempts).toEqual([0]);
    await clock.advanceTo(60_000);
    expect(attempts).toEqual([0, 60_000]);
  });

  it("sends no off while the token is refused", async () => {
    const { clock, attempts, publisher, answer } = setup();
    answer({ status: 401 });
    publisher.start();
    await clock.advanceTo(1000);
    await publisher.stop({ sendOff: true });
    expect(attempts).toEqual([0]);
  });

  it("publishes nothing while the source is not ready, then publishes on the next change", async () => {
    const { clock, sent, logs, publisher, setState } = setup();
    setState(null);
    publisher.start();
    await clock.advanceTo(1_300_000);
    expect(sent).toHaveLength(0);
    expect(clock.pendingCount()).toBe(0);
    expect(logs[0]).toMatchObject({ ev: "skip", reason: "not-ready" });

    setState(snapshotOf([item("a1")]));
    publisher.notifyChange();
    await clock.advanceTo(1_302_000);
    expect(sent).toHaveLength(1);
    expect(sent[0].summary).toMatchObject({ hb: false, at: 1_302_000 });
  });

  it("publishes again after the source comes back with the same content", async () => {
    const { clock, sent, publisher, setState } = setup();
    publisher.start();
    await clock.advanceTo(0);
    setState(null);
    publisher.notifyChange();
    await clock.advanceTo(2000);
    setState(snapshotOf([item("a1")]));
    publisher.notifyChange();
    await clock.advanceTo(4000);
    expect(sent.map((entry) => entry.at)).toEqual([0, 4000]);
  });

  it("sends off once on stop and nothing after", async () => {
    const { clock, sent, logs, publisher } = setup();
    publisher.start();
    await clock.advanceTo(0);
    publisher.notifyChange();
    await publisher.stop({ sendOff: true });
    expect(sent).toHaveLength(2);
    expect(sent[1].summary).toMatchObject({ off: true, seq: 2, hb: false });
    expect(sent[1].summary.i.map((entry) => entry.a)).toEqual(["a1"]);
    expect(logs.at(-1)).toMatchObject({ ev: "off" });
    expect(clock.pendingCount()).toBe(0);

    publisher.notifyChange();
    publisher.start();
    await clock.advanceTo(2_000_000);
    expect(sent).toHaveLength(2);
  });

  it("schedules nothing when a send in flight finishes after stop", async () => {
    let fail: (error: Error) => void = () => {};
    const { clock, publisher } = setup({
      send: () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    });
    publisher.start();
    await clock.advanceTo(0);
    const stopping = publisher.stop();
    fail(new Error("ntfy 503"));
    await stopping;
    expect(clock.pendingCount()).toBe(0);
  });

  it("stops without off when not asked to", async () => {
    const { clock, sent, publisher } = setup();
    publisher.start();
    await clock.advanceTo(0);
    await publisher.stop();
    await clock.advanceTo(2_000_000);
    expect(sent).toHaveLength(1);
  });

  it("publishes a steady stream of changes at most every two seconds", async () => {
    const { clock, sent, publisher, setState } = setup();
    publisher.start();
    await clock.advanceTo(0);
    for (let step = 1; step <= 20; step += 1) {
      await clock.advanceTo(step * 500);
      setState(snapshotOf([item(`a${step}`)]));
      publisher.notifyChange();
    }
    await clock.advanceTo(12_000);
    expect(sent.slice(1).map((entry) => entry.at)).toEqual([2500, 4500, 6500, 8500, 10_500]);
    expect(sent.at(-1)?.summary.i.map((entry) => entry.a)).toEqual(["a20"]);
    for (let index = 1; index < sent.length; index += 1) {
      expect(sent[index].at - sent[index - 1].at).toBeGreaterThanOrEqual(2000);
    }
  });

  it("keeps every body within the byte budget", async () => {
    const { clock, sent, publisher, setState } = setup();
    const big = Array.from({ length: 30 }, (_, index) =>
      item(`${index}`.padStart(36, "0"), {
        title: "가".repeat(60),
        project: "나".repeat(32),
        detail: "다".repeat(80),
      }),
    );
    setState(snapshotOf(big));
    publisher.start();
    await clock.advanceTo(600_000);
    expect(sent.length).toBeGreaterThan(1);
    for (const entry of sent) {
      expect(entry.bytes).toBeLessThanOrEqual(MAX_BODY_BYTES);
      expect(entry.summary.c).toEqual([0, 0, 30]);
    }
  });
});

describe("fnv1a32", () => {
  it("matches the reference values", () => {
    expect(fnv1a32("")).toBe("811c9dc5");
    expect(fnv1a32("a")).toBe("e40c292c");
    expect(fnv1a32("foobar")).toBe("bf9cf968");
  });
});

function sentAt(sent: readonly Sent[]): number[] {
  return sent.map((entry) => entry.at);
}

describe("createHostPublisher with a longer wait for calm changes", () => {
  const TIMING = { batchMs: 5000, calmBatchMs: 30_000 };
  const decision = (id: string) => item(id, { group: "decision", kind: "question" });
  const withDecision = (items: StatusItem[]): StatusSnapshot => ({
    ...snapshotOf(items),
    counts: {
      decision: items.filter((entry) => entry.group === "decision").length,
      review: 0,
      running: items.filter((entry) => entry.group === "running").length,
    },
  });

  async function started() {
    const run = setup(TIMING);
    run.publisher.start();
    await run.clock.advanceTo(0);
    return run;
  }

  it("collects starts and progress for the longer wait", async () => {
    const { clock, sent, publisher, setState } = await started();
    for (const at of [1000, 9000, 20_000]) {
      await clock.advanceTo(at);
      setState(snapshotOf([item("a1"), item("a2", { detail: `step ${at}` })]));
      publisher.notifyChange();
    }
    await clock.advanceTo(60_000);
    expect(sentAt(sent)).toEqual([0, 31_000]);
    expect(sent[1].summary.i[1].d).toBe("step 20000");
  });

  it("sends a new decision after the short wait, taking the pending calm change along", async () => {
    const { clock, sent, publisher, setState } = await started();
    await clock.advanceTo(1000);
    setState(withDecision([item("a1"), item("a2")]));
    publisher.notifyChange();
    await clock.advanceTo(10_000);
    setState(withDecision([decision("a3"), item("a1"), item("a2")]));
    publisher.notifyChange();
    await clock.advanceTo(60_000);
    expect(sentAt(sent)).toEqual([0, 15_000]);
    expect(sent[1].summary.c).toEqual([1, 0, 2]);
  });

  it("sends a settled decision and a failure after the short wait", async () => {
    const { clock, sent, publisher, setState } = await started();
    setState(withDecision([decision("a1")]));
    publisher.notifyChange();
    await clock.advanceTo(10_000);
    setState(withDecision([item("a1")]));
    publisher.notifyChange();
    await clock.advanceTo(20_000);
    setState(withDecision([item("a1", { group: "review", kind: "error" })]));
    publisher.notifyChange();
    await clock.advanceTo(60_000);
    expect(sentAt(sent)).toEqual([0, 5000, 15_000, 25_000]);
  });

  it("never pushes a calm batch back when an urgent change comes near its end", async () => {
    const { clock, sent, publisher, setState } = await started();
    setState(withDecision([item("a1"), item("a2")]));
    publisher.notifyChange();
    await clock.advanceTo(27_000);
    setState(withDecision([decision("a1"), item("a2")]));
    publisher.notifyChange();
    await clock.advanceTo(60_000);
    expect(sentAt(sent)).toEqual([0, 30_000]);
  });

  it("does not let a steady stream of changes hold a decision back", async () => {
    const { clock, sent, publisher, setState } = await started();
    setState(withDecision([decision("a1")]));
    for (let at = 0; at <= 8000; at += 500) {
      await clock.advanceTo(at);
      publisher.notifyChange();
    }
    expect(sentAt(sent)).toEqual([0, 5000]);
  });

  it("reads the state at most once per short wait, however many changes come in", async () => {
    let reads = 0;
    const { clock, publisher } = setup({
      ...TIMING,
      collect: () => {
        reads += 1;
        return snapshotOf([item("a1")]);
      },
    });
    publisher.start();
    await clock.advanceTo(0);
    reads = 0;
    for (let at = 100; at <= 20_000; at += 100) {
      await clock.advanceTo(at);
      publisher.notifyChange();
    }
    expect(reads).toBeLessThanOrEqual(4);
  });

  it("uses the short wait after the source was away", async () => {
    const { clock, sent, publisher, setState } = await started();
    setState(null);
    publisher.notifyChange();
    await clock.advanceTo(10_000);
    setState(snapshotOf([item("a1")]));
    publisher.notifyChange();
    await clock.advanceTo(60_000);
    expect(sentAt(sent)).toEqual([0, 15_000]);
  });
});
