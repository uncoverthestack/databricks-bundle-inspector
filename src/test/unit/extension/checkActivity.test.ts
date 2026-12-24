import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { CHECKING_DELAY_MS, CheckActivity } from "../../../extension/checkActivity.js";

function heldCheck<T>(value: T) {
  let release!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => {
    release = () => resolve(value);
    fail = reject;
  });
  return { run: () => promise, release, fail };
}

describe("which checks are running (#652)", () => {
  beforeEach(() => void jest.useFakeTimers());
  afterEach(() => void jest.useRealTimers());

  function activity() {
    const changed = jest.fn();
    const bars: Array<{ ended: boolean }> = [];
    const state = new CheckActivity({
      changed,
      showProgress: (until) => {
        const bar = { ended: false };
        bars.push(bar);
        void until.then(() => (bar.ended = true));
      },
    });
    return { state, changed, bars };
  }

  test("a quick check shows no spinner, and still ends its progress bar", async () => {
    const { state, changed, bars } = activity();
    const check = heldCheck("result");
    const done = state.during(check.run);
    expect(state.running).toBe(true);
    jest.advanceTimersByTime(CHECKING_DELAY_MS - 1);
    expect(state.showing).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    check.release();
    expect(await done).toBe("result");
    expect(state.running).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(bars).toEqual([{ ended: true }]);
    // The spinner's timer went with the check.
    jest.advanceTimersByTime(CHECKING_DELAY_MS * 2);
    expect(state.showing).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test("overlapping checks share one spinner and one bar, which end with the last", async () => {
    const { state, changed, bars } = activity();
    const first = heldCheck(1);
    const second = heldCheck(2);
    const firstDone = state.during(first.run);
    const secondDone = state.during(second.run);
    jest.advanceTimersByTime(CHECKING_DELAY_MS);
    expect(state.showing).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    first.release();
    await firstDone;
    expect([state.running, state.showing]).toEqual([true, true]);
    expect(bars).toEqual([{ ended: false }]);
    second.release();
    await secondDone;
    expect([state.running, state.showing]).toEqual([false, false]);
    expect(bars).toEqual([{ ended: true }]);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  test("a check that fails ends the spinner and the bar, and the next one starts again", async () => {
    const { state, bars } = activity();
    const failing = heldCheck(undefined);
    const failed = state.during(failing.run);
    jest.advanceTimersByTime(CHECKING_DELAY_MS);
    failing.fail(new Error("the CLI stopped"));
    await expect(failed).rejects.toThrow("the CLI stopped");
    expect([state.running, state.showing]).toEqual([false, false]);
    const next = heldCheck(undefined);
    const nextDone = state.during(next.run);
    expect(state.showing).toBe(false);
    jest.advanceTimersByTime(CHECKING_DELAY_MS);
    expect(state.showing).toBe(true);
    next.release();
    await nextDone;
    expect(bars).toEqual([{ ended: true }, { ended: true }]);
  });
});
