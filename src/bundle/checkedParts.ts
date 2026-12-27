/**
 * Which of a resource's own settings the inspector checked, for the types where it checks only some
 * (#1195). A setting it couldn't judge, such as a path from a variable, is left out, so the overview
 * never says something was checked when it wasn't.
 */
import type { CheckedPart } from "./bundleOverview.js";
import type { BundleGraphNode } from "./graph/bundleGraph.js";
import { checksAlertColumns } from "./pipelineAndAlertChecks.js";
import { resourcePath } from "./resourcePathChecks.js";

/**
 * @param judgedNames The resources whose name was judged, from {@link resourcesWithJudgedName}.
 * @param judgedEmptyResults The alerts whose empty result was judged, from {@link checkAlertEmptyResults}.
 */
export function checkedParts(node: BundleGraphNode, judgedNames: ReadonlySet<string>, judgedEmptyResults: ReadonlySet<string>): CheckedPart[] {
  const local = resourcePath(node);
  return [
    ...(judgedNames.has(node.id) ? ["name" as const] : []),
    ...(local ? [local.spec.folder ? ("folder" as const) : ("file" as const)] : []),
    ...(checksAlertColumns(node) ? ["column names" as const] : []),
    ...(judgedEmptyResults.has(node.id) ? ["empty result setting" as const] : []),
    // Judged as written, whatever it is: anything but a variable with no default is a finding.
    ...(node.resourceGroup === "secrets" ? ["value" as const] : []),
  ];
}
