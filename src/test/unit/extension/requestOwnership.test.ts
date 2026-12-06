import { describe, expect, test } from "@jest/globals";
import { BundleRequestOwners, RequestOwner, type RequestCheck } from "../../../extension/requestOwnership.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** Stand in for the asynchronous CLI and file scan, publishing only at completion. */
async function publish(check: RequestCheck, work: Promise<string>, shown: string[]) {
  try {
    const result = await work;
    if (check.isCurrent()) shown.push(result);
  } catch {
    if (check.isCurrent()) shown.push("failed");
  }
}

describe("request ownership without VS Code", () => {
  test.each(["old first", "new first"])("starting a newer request prevents older publication: %s", async order => {
    const owner = new RequestOwner();
    const old = deferred<string>();
    const next = deferred<string>();
    const shown: string[] = [];
    const earlier = publish(owner.begin(), old.promise, shown);
    const newer = publish(owner.begin(), next.promise, shown);
    if (order === "old first") {
      old.resolve("old");
      await earlier;
      expect(shown).toEqual([]);
      next.resolve("new");
    } else {
      next.resolve("new");
      await newer;
      old.resolve("old");
    }
    await Promise.all([earlier, newer]);
    expect(shown).toEqual(["new"]);
  });

  test("a newer failure does not hand ownership back to an older successful check", async () => {
    const owner = new RequestOwner();
    const old = deferred<string>();
    const next = deferred<string>();
    const shown: string[] = [];
    const earlier = publish(owner.begin(), old.promise, shown);
    const newer = publish(owner.begin(), next.promise, shown);
    next.reject(new Error("CLI failed"));
    await newer;
    old.resolve("old success");
    await earlier;
    expect(shown).toEqual(["failed"]);
  });

  test("a refresh follows the current navigation until another navigation starts", async () => {
    const owner = new RequestOwner();
    const navigation = owner.begin();
    const refresh = owner.capture();
    expect(navigation.isCurrent()).toBe(true);
    const work = deferred<string>();
    const shown: string[] = [];
    const running = publish(refresh, work.promise, shown);
    const newer = owner.begin();
    work.resolve("previous bundle");
    await running;
    expect(shown).toEqual([]);
    expect(newer.isCurrent()).toBe(true);
  });

  test("closing the current request prevents its late completion and any attached refresh", async () => {
    const owner = new RequestOwner();
    const request = owner.begin();
    const refresh = owner.capture();
    const work = deferred<string>();
    const shown: string[] = [];
    const running = publish(request, work.promise, shown);
    request.cancel();
    request.cancel();
    work.resolve("closed panel");
    await running;
    expect(shown).toEqual([]);
    expect(refresh.isCurrent()).toBe(false);
  });

  test("a late close callback for an older request cannot cancel the newer request", async () => {
    const owner = new RequestOwner();
    const old = owner.begin();
    const newer = owner.begin();
    old.cancel();
    const shown: string[] = [];
    await publish(newer, Promise.resolve("new panel"), shown);
    expect(shown).toEqual(["new panel"]);
  });
});

describe("per-bundle request ownership", () => {
  test("checks for other bundles do not supersede each other", async () => {
    const owners = new BundleRequestOwners();
    const alpha = owners.begin("alpha");
    const beta = owners.begin("beta");
    owners.begin("alpha");
    const shown: string[] = [];
    await publish(alpha, Promise.resolve("stale alpha"), shown);
    await publish(beta, Promise.resolve("beta"), shown);
    expect(shown).toEqual(["beta"]);
  });

  test("removing and re-adding a bundle cannot revive its earlier check", async () => {
    const owners = new BundleRequestOwners();
    const old = owners.begin("bundle");
    const work = deferred<string>();
    const shown: string[] = [];
    const running = publish(old, work.promise, shown);
    owners.forget("bundle");
    owners.forget("not tracked");
    const newCheck = owners.begin("bundle");
    await publish(newCheck, Promise.resolve("re-added bundle"), shown);
    work.resolve("removed bundle");
    await running;
    expect(shown).toEqual(["re-added bundle"]);
  });

  test("forgetting one bundle leaves another bundle's check current", () => {
    const owners = new BundleRequestOwners();
    const first = owners.begin("first");
    const second = owners.begin("second");
    owners.forget("first");
    expect(first.isCurrent()).toBe(false);
    expect(second.isCurrent()).toBe(true);
  });
});
