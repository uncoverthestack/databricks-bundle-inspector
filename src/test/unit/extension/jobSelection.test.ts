import { describe, test, expect } from "@jest/globals";
import {
  nextInitialResource,
  panelResetKey,
  resourceForBundle,
  parseSelectionValue,
  resolveSelection,
  selectionValue,
} from "../../../webview/lib/jobSelection.js";

const job = (key: string) => ({ group: "jobs" as const, key });
const pipeline = (key: string) => ({ group: "pipelines" as const, key });

describe("resolveSelection", () => {
  test("keeps the user's pick while the bundle has it", () => {
    expect(resolveSelection(["job-a", "job-b"], ["p"], job("job-b"), job("job-a"))).toEqual(job("job-b"));
    expect(resolveSelection(["job-a"], ["p"], pipeline("p"), job("job-a"))).toEqual(pipeline("p"));
  });

  test("falls back to what the extension asked for", () => {
    expect(resolveSelection(["job-a", "job-b"], [], job("job-missing"), job("job-b"))).toEqual(job("job-b"));
    expect(resolveSelection(["job-a"], ["p", "q"], undefined, pipeline("q"))).toEqual(pipeline("q"));
  });

  test("opens on the overview when nothing is picked or asked for", () => {
    expect(resolveSelection(["job-a", "job-b"], ["p"])).toBeUndefined();
    expect(resolveSelection(["job-a"], [], job("gone"), pipeline("gone"))).toBeUndefined();
    expect(resolveSelection([], ["p", "q"], job("gone"), job("gone"))).toBeUndefined();
  });

  test("a Lakebase project's branches page, while the bundle has the project (issue 543)", () => {
    const project = { group: "postgres_projects" as const, key: "orders_db" };
    expect(resolveSelection(["job-a"], [], project, undefined, ["orders_db"])).toEqual(project);
    expect(resolveSelection(["job-a"], [], project, undefined, [])).toBeUndefined();
    expect(parseSelectionValue(selectionValue(project))).toEqual(project);
  });

  test("going back to the overview beats what the extension asked for", () => {
    expect(resolveSelection(["job-a"], [], { group: "overview" }, job("job-a"))).toBeUndefined();
  });

  test("a key in the other group doesn't count", () => {
    // A job and a pipeline may share a key; the group decides which one is meant.
    expect(resolveSelection(["shared"], ["other"], pipeline("shared"))).toBeUndefined();
    expect(resolveSelection(["a"], ["shared"], job("shared"), job("a"))).toEqual(job("a"));
  });

  test("gives nothing when the bundle has neither", () => {
    expect(resolveSelection([], [], job("a"), pipeline("b"))).toBeUndefined();
  });
});

describe("selectionValue", () => {
  test.each([job("ingest"), pipeline("bronze"), job("a:b"), pipeline(""), job("jobs:x")])(
    "reads back %j",
    (selection) => {
      expect(parseSelectionValue(selectionValue(selection))).toEqual(selection);
    },
  );

  test("rejects anything else", () => {
    expect(parseSelectionValue("ingest")).toBeUndefined();
    expect(parseSelectionValue("models:x")).toBeUndefined();
    expect(parseSelectionValue("")).toBeUndefined();
  });
});

describe("panelResetKey", () => {
  test("another bundle starts the panel fresh, even with the same job key (issue 891)", () => {
    expect(panelResetKey("/repo/a", null, undefined)).not.toBe(panelResetKey("/repo/b", null, undefined));
  });
  test("a refresh of the same bundle keeps the open page", () => {
    expect(panelResetKey("/repo/a", null, undefined)).toBe(panelResetKey("/repo/a", null, undefined));
  });
  test("show issues and an opened resource still start it fresh", () => {
    expect(panelResetKey("/repo/a", 1, undefined)).not.toBe(panelResetKey("/repo/a", 2, undefined));
    expect(panelResetKey("/repo/a", null, 1)).not.toBe(panelResetKey("/repo/a", null, 2));
  });
  test("a folder name with the separator cannot match another bundle", () => {
    expect(panelResetKey("/a:1", null, undefined)).not.toBe(panelResetKey("/a", 1, undefined));
  });
});

describe("resourceForBundle", () => {
  const probeInA = { group: "jobs" as const, key: "probe", nonce: 1, bundleRoot: "/repo/a" };
  test("keeps the resource while its bundle is shown, through refreshes and target switches", () => {
    expect(resourceForBundle(probeInA, "/repo/a")).toBe(probeInA);
  });
  test("drops it when another bundle is shown, even one with the same job key (issue 894)", () => {
    expect(resourceForBundle(probeInA, "/repo/b")).toBeUndefined();
    expect(resolveSelection(["probe"], [], undefined, resourceForBundle(probeInA, "/repo/b"))).toBeUndefined();
  });
  test("no resource asked for", () => {
    expect(resourceForBundle(null, "/repo/a")).toBeUndefined();
  });
});

describe("nextInitialResource", () => {
  const probe = { group: "jobs" as const, key: "probe", nonce: 1 };
  test("a new request replaces it, tagged with its bundle", () => {
    expect(nextInitialResource(undefined, probe, "/repo/a")).toEqual({ ...probe, bundleRoot: "/repo/a" });
  });
  test("a refresh or target switch of the same bundle keeps it", () => {
    const kept = nextInitialResource(undefined, probe, "/repo/a");
    expect(nextInitialResource(kept, undefined, "/repo/a")).toBe(kept);
  });
  test("A, then B, then A again opens A's overview, not the job asked for before (issue 894)", () => {
    let remembered = nextInitialResource(undefined, probe, "/repo/a");
    remembered = nextInitialResource(remembered, undefined, "/repo/b");
    expect(remembered).toBeUndefined();
    remembered = nextInitialResource(remembered, undefined, "/repo/a");
    expect(resolveSelection(["probe"], [], undefined, resourceForBundle(remembered, "/repo/a"))).toBeUndefined();
  });
});
