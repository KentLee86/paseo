import { Animated } from "react-native";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CALM_ADVANCE_MS, type ClockDriver, countTicks, createIndicatorClock } from "./clock";
import { CALM_TICK_MS } from "./pace";

const PERIOD_MS = 900;
const STEPS = 27;
const STEP_MS = PERIOD_MS / STEPS;

// Animated only pushes a derived value to a mounted view, so this asks the node for it the way the
// view's props do.
function read(node: object): number {
  if (!("__getValue" in node) || typeof node.__getValue !== "function") {
    throw new Error("Not an Animated node");
  }
  return Number(node.__getValue());
}

// Float arithmetic in the driver leaves noise far below a pixel.
function rounded(position: number): number {
  return Math.round(position * 1e6) / 1e6;
}

// Where the cycle is at each of the given clock readings.
function positionsAt(elapsed: number[], steps?: number): number[] {
  const elapsedMs = new Animated.Value(0);
  const position = createIndicatorClock(elapsedMs).cycle(PERIOD_MS, { steps });
  return elapsed.map((ms) => {
    elapsedMs.setValue(ms);
    return rounded(read(position));
  });
}

// A display's frames, as the native driver's clock counts them: whole frames from zero.
function frames(hz: number, count: number): number[] {
  return Array.from({ length: count }, (_, frame) => (frame * 1000) / hz);
}

// A driver that advances nothing by itself, so the test decides when each span ends and when the
// native driver says where a stopped clock is.
function heldDriver() {
  const spansFromMs: number[] = [];
  const reports: ((heldMs: number) => void)[] = [];
  let onEnd: ((result: { finished: boolean }) => void) | null = null;
  function end(finished: boolean) {
    const ended = onEnd;
    onEnd = null;
    ended?.({ finished });
  }
  return {
    drive(_elapsedMs: Animated.Value, fromMs: number): ClockDriver {
      spansFromMs.push(fromMs);
      return {
        start(ended) {
          onEnd = ended;
        },
        stop(onHeld) {
          reports.push(onHeld);
          end(false);
        },
      };
    },
    /** What the native driver reports when it has counted a whole span. */
    finish: () => end(true),
    /** The native driver's answer to the oldest stop it has not answered. */
    reportHeld: (heldMs: number) => reports.shift()?.(heldMs),
    running: () => onEnd !== null,
    spansFromMs,
  };
}

// The clock stops after the commit that took its last indicator away.
async function commit(): Promise<void> {
  await Promise.resolve();
}

describe("indicator clock", () => {
  test("a cycle without steps advances with every frame", () => {
    expect(positionsAt([0, 16, 450, 899, 900, 916])).toEqual([0, 16, 450, 899, 0, 16]);
  });

  test("a stepped cycle only ever sits on one of its even steps", () => {
    const positions = positionsAt(frames(60, 3 * 54), STEPS);

    expect(new Set(positions).size).toBe(STEPS);
    for (const position of positions) {
      expect(position / STEP_MS).toBeCloseTo(Math.round(position / STEP_MS), 4);
      expect(position).toBeLessThan(PERIOD_MS);
    }
  });

  test.each([60, 90, 120])("at %i Hz every step is held for the same number of frames", (hz) => {
    const positions = positionsAt(frames(hz, hz * 3), STEPS);
    const heldFor: number[] = [];
    let run = 1;
    for (let frame = 1; frame < positions.length; frame += 1) {
      if (positions[frame] === positions[frame - 1]) {
        run += 1;
      } else {
        heldFor.push(run);
        run = 1;
      }
    }

    // The first step is cut short by the lead; every step after it is whole.
    expect(new Set(heldFor.slice(1))).toEqual(new Set([hz / 30]));
  });

  test("a frame that lands a hair early or late shows the same step", () => {
    const onTime = positionsAt(frames(60, 120), STEPS);
    const early = positionsAt(
      frames(60, 120).map((ms) => ms - 0.2),
      STEPS,
    ).slice(1);
    const late = positionsAt(
      frames(60, 120).map((ms) => ms + 0.2),
      STEPS,
    );

    expect(early).toEqual(onTime.slice(1));
    expect(late).toEqual(onTime);
  });

  test("a cycle with its own phase starts at its first step and turns over with the others", () => {
    const shimmerSteps = 41;
    const shimmerPeriodMs = shimmerSteps * STEP_MS;
    let nowMs = 0;
    const elapsedMs = new Animated.Value(0);
    const clock = createIndicatorClock(elapsedMs, () => nowMs, heldDriver().drive);
    const stop = clock.run();

    // The shared clock has been running for a while when the shimmer appears.
    nowMs = 1010;
    const ring = clock.cycle(PERIOD_MS, { steps: STEPS });
    const shimmer = clock.cycle(shimmerPeriodMs, { steps: shimmerSteps, phase: "own" });
    const readings = frames(60, 3 * 60)
      .map((ms) => ms + 1010)
      .map((ms) => {
        elapsedMs.setValue(ms);
        return { ring: rounded(read(ring)), shimmer: rounded(read(shimmer)) };
      });
    stop();

    expect(readings[0].shimmer).toBeLessThan(STEP_MS);
    const shimmerTurns: number[] = [];
    const ringTurns: number[] = [];
    for (let frame = 1; frame < readings.length; frame += 1) {
      if (readings[frame].shimmer !== readings[frame - 1].shimmer) shimmerTurns.push(frame);
      if (readings[frame].ring !== readings[frame - 1].ring) ringTurns.push(frame);
    }
    expect(shimmerTurns.length).toBeGreaterThan(80);
    expect(shimmerTurns).toEqual(ringTurns);
  });

  test("a cycle with its own phase on an idle clock starts with the clock", () => {
    const elapsedMs = new Animated.Value(0);
    const clock = createIndicatorClock(elapsedMs, () => 5000);
    const shimmer = clock.cycle(41 * STEP_MS, { steps: 41, phase: "own" });

    expect(read(shimmer)).toBe(0);
  });

  test("a span that ends under a running indicator is followed by one from where it ended", async () => {
    let nowMs = 0;
    const driver = heldDriver();
    const clock = createIndicatorClock(new Animated.Value(0), () => nowMs, driver.drive);
    const stop = clock.run();

    // The JS thread hears about the end a few milliseconds after it.
    nowMs = 600_012;
    driver.finish();

    expect(driver.running()).toBe(true);
    expect(driver.spansFromMs).toEqual([0, 600_000]);

    stop();
    await commit();
    expect(driver.running()).toBe(false);
  });

  test("a stopped clock holds its time and counts on from it", async () => {
    let nowMs = 0;
    const driver = heldDriver();
    const clock = createIndicatorClock(new Animated.Value(0), () => nowMs, driver.drive);

    const stop = clock.run();
    nowMs = 5000;
    stop();
    await commit();
    expect(driver.running()).toBe(false);
    // The native driver started counting a frame after the JS thread asked.
    driver.reportHeld(4983);

    nowMs = 90_000;
    clock.run();

    expect(driver.spansFromMs).toEqual([0, 4983]);
  });

  test("a clock restarted before the driver reports counts on from its own reading", async () => {
    let nowMs = 0;
    const driver = heldDriver();
    const clock = createIndicatorClock(new Animated.Value(0), () => nowMs, driver.drive);

    const stopFirst = clock.run();
    nowMs = 5000;
    stopFirst();
    await commit();
    const stopSecond = clock.run();
    nowMs = 7000;
    stopSecond();
    await commit();
    // The answer to the first stop arrives after the second.
    driver.reportHeld(4983);
    clock.run();

    expect(driver.spansFromMs).toEqual([0, 5000, 7000]);
  });

  test("the clock keeps counting when one indicator takes over from another in a commit", async () => {
    const driver = heldDriver();
    const clock = createIndicatorClock(new Animated.Value(0), () => 0, driver.drive);

    const stopChat = clock.run();
    stopChat();
    const stopSidebar = clock.run();
    await commit();

    expect(driver.running()).toBe(true);
    expect(driver.spansFromMs).toEqual([0]);

    stopSidebar();
    await commit();
    expect(driver.running()).toBe(false);
  });

  test("a cycle with its own phase on a stopped clock starts where the clock will count on", async () => {
    let nowMs = 0;
    const elapsedMs = new Animated.Value(0);
    const driver = heldDriver();
    const clock = createIndicatorClock(elapsedMs, () => nowMs, driver.drive);
    const stop = clock.run();
    nowMs = 5000;
    stop();
    await commit();
    driver.reportHeld(4983);

    const shimmer = clock.cycle(41 * STEP_MS, { steps: 41, phase: "own" });
    elapsedMs.setValue(4983);

    expect(read(shimmer)).toBeLessThan(STEP_MS);
  });

  test("a cycle with its own phase starts at its first step in a later span too", () => {
    let nowMs = 0;
    const elapsedMs = new Animated.Value(0);
    const driver = heldDriver();
    const clock = createIndicatorClock(elapsedMs, () => nowMs, driver.drive);
    const stop = clock.run();

    nowMs = 600_012;
    driver.finish();
    // The second span started at 600 000 on the clock, 12 ms late on the JS thread.
    nowMs = 640_012;
    const shimmer = clock.cycle(41 * STEP_MS, { steps: 41, phase: "own" });
    elapsedMs.setValue(640_000);
    stop();

    expect(read(shimmer)).toBeLessThan(STEP_MS);
  });
});

describe("the calm pace", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 10_200 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("ticks on the wall clock's half seconds and nowhere between", () => {
    const elapsedMs = new Animated.Value(0);
    const ticks = countTicks(elapsedMs, 300);
    ticks.start(() => {});

    vi.advanceTimersByTime(299);
    expect(read(elapsedMs)).toBe(0);
    vi.advanceTimersByTime(1);
    expect(read(elapsedMs)).toBeCloseTo(300 + CALM_ADVANCE_MS);
    vi.advanceTimersByTime(CALM_TICK_MS - 1);
    expect(read(elapsedMs)).toBeCloseTo(300 + CALM_ADVANCE_MS);
    vi.advanceTimersByTime(1);
    expect(read(elapsedMs)).toBeCloseTo(300 + 2 * CALM_ADVANCE_MS);

    let held = 0;
    ticks.stop((ms) => (held = ms));
    vi.advanceTimersByTime(CALM_TICK_MS * 4);
    expect(held).toBeCloseTo(300 + 2 * CALM_ADVANCE_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a tick moves a ring by the same ninth of a turn, all the way round", () => {
    const elapsedMs = new Animated.Value(0);
    const clock = createIndicatorClock(elapsedMs, () => 0, heldDriver().drive);
    clock.setCalm(true);
    const ring = clock.cycle(PERIOD_MS, { steps: STEPS });
    const stop = clock.run();
    const positions = Array.from({ length: 10 }, () => {
      vi.advanceTimersByTime(CALM_TICK_MS);
      return Math.round(read(ring));
    });
    stop();
    expect(positions).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 0, 100]);
  });

  test("changing the pace goes on from where the clock stood", async () => {
    let nowMs = 0;
    const elapsedMs = new Animated.Value(0);
    const driver = heldDriver();
    const clock = createIndicatorClock(elapsedMs, () => nowMs, driver.drive);
    const stop = clock.run();

    nowMs = 5000;
    clock.setCalm(true);
    expect(driver.running()).toBe(false);
    // Nothing counts until the native driver has said where it stopped.
    expect(vi.getTimerCount()).toBe(0);
    driver.reportHeld(4983);
    vi.advanceTimersByTime(300);
    expect(read(elapsedMs)).toBeCloseTo(4983 + CALM_ADVANCE_MS);

    clock.setCalm(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(driver.spansFromMs[0]).toBe(0);
    expect(driver.spansFromMs[1]).toBeCloseTo(4983 + CALM_ADVANCE_MS);

    stop();
    await commit();
    expect(driver.running()).toBe(false);
  });

  test("asking again for the pace it has leaves the count alone", () => {
    const driver = heldDriver();
    const clock = createIndicatorClock(new Animated.Value(0), () => 0, driver.drive);
    const stop = clock.run();
    clock.setCalm(false);
    expect(driver.running()).toBe(true);
    expect(driver.spansFromMs).toEqual([0]);
    stop();
  });

  test("changing the pace starts nothing while no indicator runs", async () => {
    const driver = heldDriver();
    const clock = createIndicatorClock(new Animated.Value(0), () => 0, driver.drive);
    clock.setCalm(true);
    expect(vi.getTimerCount()).toBe(0);

    // The last indicator leaves between the stop and the driver's answer.
    clock.setCalm(false);
    const stop = clock.run();
    clock.setCalm(true);
    stop();
    driver.reportHeld(16);
    await commit();
    expect(vi.getTimerCount()).toBe(0);
  });
});
