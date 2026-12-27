/** Lakebase endpoints a deploy may refuse (#1251). */
import type { InspectorIssue } from "./analysis/findings.js";
import { issueLocation } from "./issueParts.js";
import type { SourceFile } from "./jobStructure.js";
import { FIRST_BRANCH, parseLakebasePath } from "./lakebaseBranches.js";
import { deployedResources, entry, type Deployed } from "./rejectedSettings.js";
import type { YamlLocation } from "./sourceLocations.js";
import { keyLocator } from "./targetChecks.js";

const GROUP = "postgres_endpoints";
/** The ID Databricks gives the read-write endpoint each new branch comes with. */
const OWN_ENDPOINT = "primary";

/** An endpoint deploy may refuse, and what it needs, on each target it holds for. */
export interface LakebaseEndpointFinding {
  /** `resources.postgres_endpoints.<key>`. */
  resourceId: string;
  /** The branch as the bundle names it. */
  branch: string;
  /** The setting to change, or the one the missing setting goes next to. */
  field: "endpoint_id" | "replace_existing";
  /** `endpoint_id: primary`, `replace_existing: true`. */
  settings: string[];
  /** Named only when the endpoint is fine, or needs something else, on another target. */
  targets?: string[];
  location?: YamlLocation;
}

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
 * from a snapshot is left out, as it wasn't tested. With no target picked, each target's own
 * settings count, as a target can set what the endpoint needs.
 *
 * @param cliOutput What `bundle validate -o json` prints.
 * @param activeTarget The target the CLI resolved, if any.
 */
export function findLakebaseEndpointProblems(cliOutput: unknown, files: SourceFile[], activeTarget?: string | null): LakebaseEndpointFinding[] {
  const { resolved, resourcesOf } = deployedResources(cliOutput, activeTarget);
  const endpoints = resourcesOf(GROUP);
  if (endpoints.length === 0) return [];
  const deployedAs = (group: string) => {
    const byKey = new Map(resourcesOf(group).map(({ key, deployed }) => [key, deployed]));
    return (key: string, target: string | undefined) => byKey.get(key)?.find((at) => at.target === target);
  };
  const branchOn = deployedAs("postgres_branches");
  const projectOn = deployedAs("postgres_projects");
  const locate = keyLocator(files);

  /** The branch's name when a deploy of this bundle to that target creates it. */
  const newBranch = (parent: unknown, target: string | undefined): string | undefined => {
    const path = parseLakebasePath(parent);
    if (!path) return undefined;
    if (path.branchKey) {
      const branch = branchOn(path.branchKey, target);
      if (!branch || branch.value("source_snapshot") !== undefined) return undefined;
      const takenOver = known(branch.value("replace_existing"));
      if (!takenOver) return undefined;
      // One that is taken over was there before, unless its project is new too.
      if (String(takenOver.value) === "true" && !parseLakebasePath(branch.value("parent"))?.projectKey) return undefined;
      return path.branchKey;
    }
    const isNew = path.projectKey !== undefined && projectOn(path.projectKey, target) !== undefined;
    return isNew && path.branchText === FIRST_BRANCH ? FIRST_BRANCH : undefined;
  };

  const problemOn = (at: Deployed) => {
    if (at.value("endpoint_type") !== "ENDPOINT_TYPE_READ_WRITE") return undefined;
    const branch = newBranch(at.value("parent"), at.target);
    if (branch === undefined) return undefined;
    const [endpointId, takesOver] = [known(at.value("endpoint_id")), known(at.value("replace_existing"))];
    const wrongId = endpointId !== undefined && endpointId.value !== OWN_ENDPOINT;
    const notTakenOver = takesOver !== undefined && String(takesOver.value) !== "true";
    if (!wrongId && !notTakenOver) return undefined;
    const field: LakebaseEndpointFinding["field"] = !wrongId && at.value("replace_existing") !== undefined ? "replace_existing" : "endpoint_id";
    const settings = [...(wrongId ? [`endpoint_id: ${OWN_ENDPOINT}`] : []), ...(notTakenOver ? ["replace_existing: true"] : [])];
    return { at, branch, field, settings, inOverride: entry(at.override, field) !== undefined };
  };

  return endpoints.flatMap(({ key, deployed }) => {
    // One finding for each line to change and what it needs, however many targets it holds for.
    const mistakes = new Map<string, Array<NonNullable<ReturnType<typeof problemOn>>>>();
    for (const at of deployed) {
      const problem = problemOn(at);
      if (!problem) continue;
      const mistake = JSON.stringify([problem.inOverride ? at.target : null, problem.branch, problem.field, problem.settings]);
      mistakes.set(mistake, [...(mistakes.get(mistake) ?? []), problem]);
    }
    return [...mistakes.values()].map((on): LakebaseEndpointFinding => {
      const { at, branch, field, settings, inOverride } = on[0]!;
      const inTarget = inOverride || resolved ? at.target : undefined;
      const own = ["resources", GROUP, key];
      const targets = on.flatMap((each) => each.at.target ?? []);
      const location =
        (inTarget ? locate(["targets", inTarget, ...own, field]) : undefined) ??
        locate([...own, field]) ?? locate(own) ?? (at.target ? locate(["targets", at.target, ...own]) : undefined);
      return {
        resourceId: own.join("."), branch, field, settings,
        ...(resolved || on.length === deployed.length ? {} : { targets }),
        ...(location ? { location } : {}),
      };
    });
  });
}

/** The findings as the issue list shows them. */
export function lakebaseEndpointIssues(findings: readonly LakebaseEndpointFinding[]): InspectorIssue[] {
  return findings.map(({ resourceId, branch, field, settings, targets, location }) => {
    const where = targets ? ` on ${targets.length === 1 ? "target" : "targets"} ${targets.map((name) => `"${name}"`).join(", ")}` : "";
    return {
      id: `lakebase-endpoint:${resourceId}${targets ? `@${targets[0]}` : ""}`,
      severity: "warning",
      kind: "read_write_endpoint_exists",
      title: `Branch "${branch}" comes with a read-write endpoint, so deploy may refuse to create this one${where}.`,
      resourceId,
      yamlPath: `${resourceId}.${field}`,
      fixHint: `Set ${settings.join(" and ")}. This takes over the endpoint the branch comes with, called primary, instead of adding a second one.`,
      ...issueLocation(location?.file, location?.line, location?.column),
    };
  });
}
