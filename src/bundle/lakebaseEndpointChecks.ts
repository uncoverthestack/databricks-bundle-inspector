/** Lakebase endpoints a deploy may refuse (#1251). */
import type { InspectorIssue } from "./analysis/findings.js";
import type { BundleGraph } from "./graph/bundleGraph.js";
import { issueLocation } from "./issueParts.js";
import { FIRST_BRANCH, parseLakebasePath } from "./lakebaseBranches.js";

const ENDPOINT = /^resources\.postgres_endpoints\.[^.]+$/;
/** The ID Databricks gives the read-write endpoint each new branch comes with. */
const OWN_ENDPOINT = "primary";

type Known = { value: unknown } | undefined;

/** A setting's value, or nothing while a variable in it isn't filled in. */
const known = (value: unknown): Known => (typeof value === "string" && value.includes("${") ? undefined : { value });

/**
 * Every new branch comes with a read-write endpoint called `primary`, and so does `production` of
 * a new project. A second one is refused, so the bundle has to take that one over, which needs
 * both `endpoint_id: primary` and `replace_existing: true`. Validate and plan say nothing (live,
 * CLI v1.33.0, 2026-12-25 and 2026-12-27).
 *
 * Only for a branch this bundle makes: what another one has can't be seen from here. A branch made
 * from a snapshot is left out, as it wasn't tested.
 */
export function lakebaseEndpointIssues(graph: BundleGraph): InspectorIssue[] {
  const dataOf = new Map(graph.nodes.map((node) => [node.id, node.data as Record<string, unknown> | undefined]));

  /** The branch's name when a deploy of this bundle creates it. */
  const newBranch = (parent: unknown): string | undefined => {
    const path = parseLakebasePath(parent);
    if (!path) return undefined;
    if (path.branchKey) {
      const branch = dataOf.get(`resources.postgres_branches.${path.branchKey}`);
      if (!branch || branch.source_snapshot !== undefined) return undefined;
      const takenOver = known(branch.replace_existing);
      if (!takenOver) return undefined;
      // One that is taken over was there before, unless its project is new too.
      if (String(takenOver.value) === "true" && !parseLakebasePath(branch.parent)?.projectKey) return undefined;
      return path.branchKey;
    }
    const isNew = path.projectKey !== undefined && dataOf.has(`resources.postgres_projects.${path.projectKey}`);
    return isNew && path.branchText === FIRST_BRANCH ? FIRST_BRANCH : undefined;
  };

  return graph.nodes.flatMap((node): InspectorIssue[] => {
    if (!ENDPOINT.test(node.id)) return [];
    const { parent, endpoint_type: type, endpoint_id: id, replace_existing: replace } = (node.data ?? {}) as Record<string, unknown>;
    if (type !== "ENDPOINT_TYPE_READ_WRITE") return [];
    const branch = newBranch(parent);
    if (branch === undefined) return [];
    const [endpointId, takesOver] = [known(id), known(replace)];
    const wrongId = endpointId !== undefined && endpointId.value !== OWN_ENDPOINT;
    const notTakenOver = takesOver !== undefined && String(takesOver.value) !== "true";
    if (!wrongId && !notTakenOver) return [];
    const field = !wrongId && replace !== undefined ? "replace_existing" : "endpoint_id";
    const line = node.fieldLines?.[field];
    const settings = [...(wrongId ? ["endpoint_id: primary"] : []), ...(notTakenOver ? ["replace_existing: true"] : [])];
    return [
      {
        id: `lakebase-endpoint:${node.id}`,
        severity: "warning",
        kind: "read_write_endpoint_exists",
        title: `Branch "${branch}" comes with a read-write endpoint, so deploy may refuse to create this one.`,
        resourceId: node.id,
        yamlPath: `${node.id}.${field}`,
        fixHint: `Set ${settings.join(" and ")}. This takes over the endpoint the branch comes with, called primary, instead of adding a second one.`,
        ...issueLocation(line ? node.fieldFiles?.[field] ?? node.sourceFile : node.sourceFile, line ?? node.sourceLine),
      },
    ];
  });
}
