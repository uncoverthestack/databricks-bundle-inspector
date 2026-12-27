/** Alerts a deploy refuses for what they do when their query returns nothing (#1250). */
import path from "node:path";
import type { InspectorIssue } from "./analysis/findings.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { issueLocation } from "./issueParts.js";
import type { SourceFile } from "./jobStructure.js";
import { deployedResources, entry, type Deployed } from "./rejectedSettings.js";
import type { YamlLocation } from "./sourceLocations.js";
import { keyLocator } from "./targetChecks.js";
import { resolveExpressionForTarget } from "./targetResolution.js";

/** An alert with `UNKNOWN`, on each target it holds for. */
export interface AlertEmptyResultFinding {
  /** `resources.alerts.<key>`. */
  resourceId: string;
  /** The setting on the line to look at: the state itself, or the file that sets it. */
  field: "evaluation.empty_result_state" | "file_path";
  /** The name of the alert file, when that is what sets it. */
  alertFile?: string;
  /** Named only when the alert is fine on another target. */
  targets?: string[];
  location?: YamlLocation;
}

export interface AlertEmptyResults {
  findings: AlertEmptyResultFinding[];
  /** The ids of the alerts whose setting is known on every target, right or wrong. */
  judged: ReadonlySet<string>;
}

const stateIn = (settings: unknown): unknown => entry(entry(settings, "evaluation"), "empty_result_state") ?? undefined;

/** The state an alert file sets. Nothing when it isn't JSON, which the CLI reports itself. */
function stateInFile(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return stateIn(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/**
 * `empty_result_state: UNKNOWN` is one of the values the bundle schema lists, so validate and plan
 * pass, but Databricks refuses the alert: "contains UNKNOWN in evaluation empty result state".
 * Every other value deploys, also `unknown` and an empty one (live, CLI v1.33.0, 2026-12-27, 2 runs
 * each), so only the exact word counts.
 *
 * With a target picked, the CLI prints what an alert file sets. The structural preview doesn't, so
 * there the file is read. A target that names another file isn't judged in the preview.
 *
 * @param cliOutput What `bundle validate -o json` prints.
 * @param activeTarget The target the CLI resolved, if any.
 * @param alertFile The text of the file an alert's own `file_path` names, by the alert's key.
 */
export function checkAlertEmptyResults(
  cliOutput: unknown,
  files: SourceFile[],
  activeTarget: string | null | undefined,
  alertFile: (key: string) => string | undefined,
): AlertEmptyResults {
  const { resolved, resourcesOf } = deployedResources(cliOutput, activeTarget);
  const locate = keyLocator(files);
  const judged = new Set<string>();

  const findings = resourcesOf("alerts").flatMap(({ key, deployed }): AlertEmptyResultFinding[] => {
    const own = ["resources", "alerts", key];
    const resourceId = own.join(".");
    const read = deployed.map((at: Deployed) => {
      const filePath = at.value("file_path");
      const fromFile = typeof filePath === "string" && filePath !== "";
      const written = fromFile && !resolved
        ? entry(at.override, "file_path") === undefined ? stateInFile(alertFile(key)) : undefined
        : stateIn(at.override) ?? stateIn(at.own);
      const state = typeof written === "string" ? resolveExpressionForTarget(written, cliOutput as ParsedBundleConfig, at.target).value : undefined;
      return { at, state, filePath: fromFile ? filePath : undefined, inOverride: !fromFile && stateIn(at.override) !== undefined };
    });
    if (read.length > 0 && read.every(({ state }) => state !== undefined && !state.includes("${"))) judged.add(resourceId);

    // One finding for each line to change, however many targets it holds for.
    const wrong = read.filter(({ state }) => state === "UNKNOWN");
    const lines = new Map<string | undefined, typeof wrong>();
    for (const each of wrong) {
      const line = each.inOverride ? each.at.target : undefined;
      lines.set(line, [...(lines.get(line) ?? []), each]);
    }
    return [...lines.values()].map((on) => {
      const { at, filePath, inOverride } = on[0]!;
      const field = filePath === undefined ? "evaluation.empty_result_state" : "file_path";
      const setting = field.split(".");
      const inTarget = inOverride || resolved ? at.target : undefined;
      const location =
        (inTarget ? locate(["targets", inTarget, ...own, ...setting]) : undefined) ??
        locate([...own, ...setting]) ?? locate(own) ?? (at.target ? locate(["targets", at.target, ...own]) : undefined);
      return {
        resourceId,
        field,
        ...(filePath === undefined ? {} : { alertFile: path.posix.basename(filePath.replaceAll("\\", "/")) }),
        ...(resolved || on.length === deployed.length ? {} : { targets: on.flatMap((each) => each.at.target ?? []) }),
        ...(location ? { location } : {}),
      };
    });
  });
  return { findings, judged };
}

/** The findings as the issue list shows them. */
export function alertEmptyResultIssues(findings: readonly AlertEmptyResultFinding[]): InspectorIssue[] {
  return findings.map(({ resourceId, field, alertFile, targets, location }) => {
    const where = targets ? ` on ${targets.length === 1 ? "target" : "targets"} ${targets.map((name) => `"${name}"`).join(", ")}` : "";
    return {
      id: `alert-empty-result:${resourceId}${targets ? `@${targets[0]}` : ""}`,
      severity: "warning",
      kind: "alert_empty_result_unknown",
      title: `Alert "${resourceId.slice("resources.alerts.".length)}" uses UNKNOWN for an empty result${where}, so deploy may fail.`,
      resourceId,
      yamlPath: `${resourceId}.${field}`,
      fixHint:
        `Set empty_result_state${alertFile ? ` in ${alertFile}` : ""} to OK, TRIGGERED or ERROR, whichever an empty result should mean. ` +
        "Without it, an empty result counts as ERROR.",
      ...issueLocation(location?.file, location?.line, location?.column),
    };
  });
}
