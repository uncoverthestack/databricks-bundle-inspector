import { describe, expect, jest, test } from "@jest/globals";
import { BundleRefreshQueue } from "../../../extension/bundleRefreshQueue.js";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("refresh check admission and completion", () => {
  test("reserves before awaiting, shows only admitted checks as checking, and hands slots over in order", async () => {
    const changed = jest.fn();
    const queue = new BundleRefreshQueue(2, changed);
    const alpha = gate();
    const beta = gate();
    const gamma = gate();
    const order: string[] = [];
    const start = (root: string, held: ReturnType<typeof gate>) => queue.run(root, async () => {
      order.push(root);
      await held.promise;
      return root;
    });
    expect(queue.hasPending).toBe(false);
    const a = start("alpha", alpha);
    const b = start("beta", beta);
    const c = start("gamma", gamma);
    expect(queue.has("alpha")).toBe(true);
    expect(queue.has("gamma")).toBe(true);
    expect(queue.isChecking("alpha")).toBe(false);
    expect(queue.hasPending).toBe(true);
    await tick();
    expect(order).toEqual(["alpha", "beta"]);
    expect(queue.isChecking("alpha")).toBe(true);
    expect(queue.isChecking("beta")).toBe(true);
    expect(queue.isChecking("gamma")).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
    alpha.release();
    expect(await a).toBe("alpha");
    await tick();
    expect(order).toEqual(["alpha", "beta", "gamma"]);
    expect(queue.has("alpha")).toBe(false);
    expect(queue.isChecking("gamma")).toBe(true);
    beta.release();
    gamma.release();
    expect(await Promise.all([b, c])).toEqual(["beta", "gamma"]);
    expect(queue.hasPending).toBe(false);
    expect(queue.isChecking("gamma")).toBe(false);
    expect(changed).toHaveBeenCalledTimes(6);
  });

  test("duplicate refreshes cannot replace waiting or running work", async () => {
    const queue = new BundleRefreshQueue(1, () => undefined);
    const held = gate();
    const blocker = queue.run("alpha", () => held.promise);
    const beta = gate();
    const original = jest.fn(() => beta.promise);
    const waiting = queue.run("beta", original);
    const duplicate = jest.fn(async () => "unexpected");
    expect(await queue.run("beta", duplicate)).toBeUndefined();
    expect(original).not.toHaveBeenCalled();
    expect(duplicate).not.toHaveBeenCalled();
    held.release();
    await blocker;
    await tick();
    expect(queue.isChecking("beta")).toBe(true);
    expect(original).toHaveBeenCalledTimes(1);
    expect(await queue.run("beta", duplicate)).toBeUndefined();
    expect(duplicate).not.toHaveBeenCalled();
    beta.release();
    await waiting;
    expect(queue.hasPending).toBe(false);
    expect(await queue.run("beta", async () => "next check")).toBe("next check");
  });

  test("a failed check releases its bundle and slot for waiting work and later retries", async () => {
    const queue = new BundleRefreshQueue(1, () => undefined);
    const held = gate();
    const error = new Error("validation failed");
    const first = queue.run("alpha", async () => { await held.promise; throw error; });
    const failure = expect(first).rejects.toBe(error);
    const next = queue.run("beta", async () => "beta result");
    held.release();
    await failure;
    expect(await next).toBe("beta result");
    expect(queue.hasPending).toBe(false);
    expect(await queue.run("alpha", async () => "retry result")).toBe("retry result");
  });

  test("a check skipped after waiting still releases ownership", async () => {
    const queue = new BundleRefreshQueue(1, () => undefined);
    const held = gate();
    const first = queue.run("alpha", () => held.promise);
    let removed = false;
    const validate = jest.fn(async () => "result");
    const second = queue.run("beta", async () => removed ? undefined : validate());
    removed = true;
    held.release();
    await first;
    expect(await second).toBeUndefined();
    expect(validate).not.toHaveBeenCalled();
    expect(queue.hasPending).toBe(false);
    expect(await queue.run("beta", validate)).toBe("result");
  });

  test("a synchronous failure cannot strand a reservation", async () => {
    const queue = new BundleRefreshQueue(1, () => undefined);
    await expect(queue.run("alpha", () => { throw new Error("before awaiting"); })).rejects.toThrow("before awaiting");
    expect(queue.has("alpha")).toBe(false);
    expect(queue.hasPending).toBe(false);
    expect(await queue.run("alpha", async () => "recovered")).toBe("recovered");
  });

  test("a sidebar update failure also releases capacity", async () => {
    const changed = jest.fn<() => void>().mockImplementationOnce(() => { throw new Error("sidebar failed"); });
    const queue = new BundleRefreshQueue(1, changed);
    const check = jest.fn(async () => "result");
    await expect(queue.run("alpha", check)).rejects.toThrow("sidebar failed");
    expect(check).not.toHaveBeenCalled();
    expect(queue.hasPending).toBe(false);
    expect(await queue.run("beta", check)).toBe("result");
  });
});
