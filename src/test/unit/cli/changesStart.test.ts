import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import type * as CompareModule from "../../../bundle/diff/compareWithGit.js";
import type * as GitModule from "../../../bundle/diff/gitVersions.js";

const mockCommitOf = jest.fn<typeof GitModule.commitOf>();
const mockCompare = jest.fn<typeof CompareModule.compareToDraw>();
jest.mock("../../../bundle/diff/gitVersions.js", () => ({ ...jest.requireActual<typeof GitModule>("../../../bundle/diff/gitVersions.js"), commitOf: mockCommitOf }));
jest.mock("../../../bundle/diff/compareWithGit.js", () => ({ ...jest.requireActual<typeof CompareModule>("../../../bundle/diff/compareWithGit.js"), compareToDraw: mockCompare }));

import { GitError } from "../../../bundle/diff/gitVersions.js";
import { changesIn } from "../../../cli/changes.js";

const changes = () => changesIn(["/repo/shop"], { base: "release", databricksCli: "databricks" }, "/repo", {}, "1.0.0");

describe("the branch --base names, when Git can't be asked for it", () => {
  beforeEach(() => {
    mockCompare.mockReset().mockResolvedValue({ diff: { schemaVersion: 1, status: "cannotCompare", reason: { code: "noCommits" } } });
  });

  test("is a setup problem, never a comparison with another branch", async () => {
    mockCommitOf.mockRejectedValue(new GitError("git rev-parse was stopped"));
    expect(await changes()).toEqual({ ok: false, message: "Git couldn't read this folder. Comparing needs Git, and the bundle in a Git repository. git rev-parse was stopped" });
    expect(mockCompare).not.toHaveBeenCalled();
  });

  test("a fault of ours isn't called one of Git", async () => {
    mockCommitOf.mockRejectedValue(new TypeError("boom"));
    await expect(changes()).rejects.toThrow("boom");
  });

  test("with an answer from Git, the comparison is with that branch", async () => {
    mockCommitOf.mockResolvedValue("c0ffee");
    await changes();
    expect(mockCompare).toHaveBeenCalledWith(expect.objectContaining({ bundleRoot: "/repo/shop", branch: "release", cliPath: "databricks" }));
  });
});
