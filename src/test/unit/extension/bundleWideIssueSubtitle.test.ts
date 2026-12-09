import { describe, expect, test } from "@jest/globals";
import { buildIssueItems } from "../../../webview/lib/issueItems.js";

// #953: a bundle-wide finding has no task name, so its message must appear once in a job's Issues list.
describe("bundle-wide finding in a job's Issues list", () => {
  const graph = { nodes: [], edges: [] } as unknown as Parameters<typeof buildIssueItems>[0];
  const job = { id: "job:nightly" };

  test("message is not repeated as the subtitle", () => {
    const items = buildIssueItems(graph, job, null, null, null, [
      { id: "a", title: "Bundle note", detail: undefined, kind: "bundle_setting", severity: "warning", resourceId: undefined, taskId: undefined } as never,
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe("Bundle note");
    expect(items[0]?.subtitle).toBeUndefined();
  });

  test("a different detail keeps the title as the subtitle", () => {
    const items = buildIssueItems(graph, job, null, null, null, [
      { id: "b", title: "Short label", detail: "Longer message", kind: "bundle_setting", severity: "warning", resourceId: undefined, taskId: undefined } as never,
    ]);
    expect(items[0]?.title).toBe("Longer message");
    expect(items[0]?.subtitle).toBe("Short label");
  });
});
