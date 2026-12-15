import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { BundleRefreshScheduler, type RefreshFlags } from "../../../extension/bundleRefreshScheduler.js";

const source: RefreshFlags = { config: false, saved: false, bundleFileSaved: false };
const config: RefreshFlags = { ...source, config: true };
const savedSource: RefreshFlags = { ...source, saved: true };
const savedBundle: RefreshFlags = { config: true, saved: true, bundleFileSaved: true };

describe("per-bundle pending refresh scheduling", () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  test("a save and its watcher events produce one check after the last event", () => {
    const refresh = jest.fn<(root: string, flags: RefreshFlags) => void>();
    const scheduler = new BundleRefreshScheduler(500, refresh);
    expect(scheduler.hasPending).toBe(false);
    scheduler.schedule("alpha", savedBundle);
    expect(scheduler.hasPending).toBe(true);
    jest.advanceTimersByTime(400);
    scheduler.schedule("alpha", source);
    jest.advanceTimersByTime(499);
    expect(refresh).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(refresh.mock.calls).toEqual([["alpha", savedBundle]]);
    jest.advanceTimersByTime(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(scheduler.hasPending).toBe(false);
  });

  test.each([
    ["configuration first", config, savedSource],
    ["save first", savedSource, config],
  ])("keeps both configuration and save reasons: %s", (_order, first, second) => {
    const refresh = jest.fn<(root: string, flags: RefreshFlags) => void>();
    const scheduler = new BundleRefreshScheduler(500, refresh);
    scheduler.schedule("alpha", first);
    scheduler.schedule("alpha", second);
    jest.advanceTimersByTime(500);
    expect(refresh.mock.calls).toEqual([["alpha", { config: true, saved: true, bundleFileSaved: false }]]);
  });

  test("bundles keep independent deadlines and reasons", () => {
    const refresh = jest.fn<(root: string, flags: RefreshFlags) => void>();
    const scheduler = new BundleRefreshScheduler(500, refresh);
    scheduler.schedule("alpha", savedBundle);
    jest.advanceTimersByTime(200);
    scheduler.schedule("beta", source);
    jest.advanceTimersByTime(300);
    expect(refresh.mock.calls).toEqual([["alpha", savedBundle]]);
    jest.advanceTimersByTime(200);
    expect(refresh.mock.calls).toEqual([["alpha", savedBundle], ["beta", source]]);
  });

  test("a busy check can reschedule itself from the callback", () => {
    const refresh = jest.fn<(root: string, flags: RefreshFlags) => void>();
    const scheduler = new BundleRefreshScheduler(500, refresh);
    refresh.mockImplementationOnce((root, flags) => scheduler.schedule(root, flags));
    scheduler.schedule("alpha", savedBundle);
    jest.advanceTimersByTime(500);
    expect(refresh).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(500);
    expect(refresh.mock.calls).toEqual([["alpha", savedBundle], ["alpha", savedBundle]]);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("the next refresh starts with fresh reasons", () => {
    const refresh = jest.fn<(root: string, flags: RefreshFlags) => void>();
    const scheduler = new BundleRefreshScheduler(500, refresh);
    scheduler.schedule("alpha", savedBundle);
    jest.advanceTimersByTime(500);
    scheduler.schedule("alpha", source);
    jest.advanceTimersByTime(500);
    expect(refresh.mock.calls).toEqual([["alpha", savedBundle], ["alpha", source]]);
  });

  test("forgetting a bundle cancels only its work and re-adding it keeps no old reasons", () => {
    const refresh = jest.fn<(root: string, flags: RefreshFlags) => void>();
    const scheduler = new BundleRefreshScheduler(500, refresh);
    scheduler.schedule("alpha", savedBundle);
    scheduler.schedule("beta", config);
    scheduler.forget("alpha");
    scheduler.forget("missing");
    expect(scheduler.hasPending).toBe(true);
    jest.advanceTimersByTime(500);
    expect(refresh.mock.calls).toEqual([["beta", config]]);
    expect(scheduler.hasPending).toBe(false);
    scheduler.schedule("alpha", source);
    jest.advanceTimersByTime(500);
    expect(refresh.mock.calls).toEqual([["beta", config], ["alpha", source]]);
  });

  test("disposal cancels all pending work, including timers replaced by newer events", () => {
    const refresh = jest.fn<(root: string, flags: RefreshFlags) => void>();
    const scheduler = new BundleRefreshScheduler(500, refresh);
    scheduler.schedule("alpha", savedBundle);
    scheduler.schedule("alpha", source);
    scheduler.schedule("beta", config);
    scheduler.dispose();
    scheduler.dispose();
    expect(scheduler.hasPending).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(1000);
    expect(refresh).not.toHaveBeenCalled();
  });
});
