import { expect, jest, test } from "@jest/globals";
import * as validation from "../../../bundle/validateBundle.js";
import { checkBundles } from "../../../cli/check.js";

test("preview validation timeout is a setup failure, just like target validation timeout", async () => {
  const failure: validation.BundleResult = { ok: false, error: {
    bundleDir: "/tmp/example", bundleName: "example", error: "Validation timed out", errorCode: "VALIDATION_TIMEOUT",
  } };
  const spy = jest.spyOn(validation, "validateBundle");
  try {
    spy.mockResolvedValueOnce(failure);
    expect(await checkBundles(["/tmp/example"], { path: "databricks", version: "v1.30.0" }, "/tmp", "0.10.0")).toMatchObject({ ok: false, kind: "setup" });
  } finally { spy.mockRestore(); }
});
