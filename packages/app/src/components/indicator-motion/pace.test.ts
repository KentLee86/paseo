import { describe, expect, it, vi } from "vitest";
import { createIndicatorPace } from "./pace";

describe("createIndicatorPace", () => {
  it("is calm while any reason holds and full again only once none does", () => {
    const pace = createIndicatorPace();
    expect(pace.calm()).toBe(false);
    pace.set("setting", true);
    pace.set("powerSave", true);
    pace.set("powerSave", false);
    expect(pace.calm()).toBe(true);
    expect(pace.has("powerSave")).toBe(false);
    pace.set("setting", false);
    expect(pace.calm()).toBe(false);
  });

  it("tells listeners about changes only, until they unsubscribe", () => {
    const pace = createIndicatorPace();
    const listener = vi.fn();
    const off = pace.subscribe(listener);
    pace.set("setting", false);
    expect(listener).not.toHaveBeenCalled();
    pace.set("setting", true);
    pace.set("setting", true);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    pace.set("setting", false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps two instances apart", () => {
    const first = createIndicatorPace();
    const second = createIndicatorPace();
    first.set("setting", true);
    expect(second.calm()).toBe(false);
  });
});
