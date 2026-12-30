/**
 * With no target picked, the checks read a job as the bundle writes it, before any target changes
 * it. What every target adds, such as a job parameter or a task, looked missing (#1291), and a
 * wrong value every target replaces was still reported (#1436). Here each target's own version of
 * such a job is checked too, and a finding stays only if a target has it.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { InspectorIssue, InspectorIssueKind } from "./analysis/findings.js";
import { resourcesOnTarget } from "./diff/drawnVersion.js";
import { isRecord, VariableFiller } from "./diff/resolvedResources.js";
import { WrittenBundle } from "./diff/writtenBundle.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { BUNDLE_FILE_NAMES, rootIncludedFiles } from "./includeFiles.js";
import { own } from "./ownKeys.js";

/** The findings that say something a job needs isn't there, so a target can supply it. */
const SUPPLIED_BY_TARGETS: ReadonlySet<InspectorIssueKind> = new Set<InspectorIssueKind>([
  "parameter_name_case",
  "run_job_parameter_not_declared",
  "sql_parameter_not_set",
  "task_value_not_upstream",
  "unknown_environment_key",
  "unknown_job_parameter",
  "unknown_task_dependency",
  "unknown_task_reference",
  "widget_not_set",
]);

/**
 * The findings about a value written in a job, such as a path or a reference, which a target can
 * replace. Not those about a name, a `depends_on` or an environment: a target can only add to
 * these, so the mistake is still deployed. Nor those about the code in a file.
 */
export const REPLACED_BY_TARGETS: ReadonlySet<InspectorIssueKind> = new Set<InspectorIssueKind>([
  "bundle_reference_not_filled_in",
  "condition_operand_not_number",
  "date_arithmetic_passed_as_text",
  "dollar_job_parameter_reference",
  "excluded_from_sync",
  "file_is_a_notebook",
  "for_each_inputs_not_array",
  "for_each_inputs_too_long",
  "input_outside_for_each",
  "invalid_date_arithmetic",
  "job_parameter_in_default",
  "job_parameter_reference_with_dot",
  "missing_file",
  "not_a_notebook",
  "notebook_missing_extension",
  "path_is_a_folder",
  "reference_needs_backticks",
  "reference_singular_plural",
  "run_job_parameter_reference_with_dot",
  "run_job_parameter_singular",
  "run_job_reference_singular_plural",
  "run_job_unknown_job",
  "task_reference_needs_quotes",
  "task_reference_not_upstream",
  "task_value_from_condition_task",
  "task_value_from_disabled_task",
  "task_value_from_other_branch",
  "task_value_from_run_job_task",
  "task_value_key_not_set",
  "task_value_unknown_task",
  "trigger_time_too_short",
  "warehouse_notebook_not_sql",
]);

const jobOf = ({ kind, taskId, resourceId }: InspectorIssue): string | undefined =>
  SUPPLIED_BY_TARGETS.has(kind) || REPLACED_BY_TARGETS.has(kind) ? /^resources\.jobs\.([^.]+)(?:\.tasks\.|$)/.exec(taskId ?? resourceId ?? "")?.[1] : undefined;

/** The same mistake wherever it is written: a target can write the setting on a line of its own. */
const mistakeOf = ({ id, file, line, column }: InspectorIssue): string => id.replace(`:${file}:${line}:${column}`, "");

/** Where a value was replaced by another wrong one, such as 30 seconds by 45: the same kind of mistake in the same task. */
const placeOf = ({ kind, taskId, resourceId }: InspectorIssue): string => `${kind} ${taskId ?? resourceId}`;

/**
 * The findings without those that no target has. If a target's version can't be worked out, every
 * finding stays: an extra warning is better than a silent gap.
 *
 * @param findingsOf The findings for a config, made the same way as `found`.
 */
export async function withoutTargetSupplied(
  found: InspectorIssue[],
  config: ParsedBundleConfig,
  bundleRoot: string,
  findingsOf: (config: ParsedBundleConfig) => Promise<InspectorIssue[]>,
): Promise<InspectorIssue[]> {
  const targets = Object.keys(config.targets ?? {});
  const changes = (target: string, job: string): boolean => {
    const resources = own(config.targets, target)?.resources;
    const jobs = isRecord(resources) ? resources.jobs : undefined;
    return isRecord(jobs) && isRecord(own(jobs, job));
  };
  // A target that leaves the job alone deploys it as it is written, so there the finding holds.
  const inDoubt = new Map(found.flatMap((issue): [InspectorIssue, string][] => {
    const job = jobOf(issue);
    return job !== undefined && targets.length > 0 && targets.every((target) => changes(target, job)) ? [[issue, job]] : [];
  }));
  if (inDoubt.size === 0) return found;
  const asWritten = new Set(found.map(mistakeOf));

  try {
    const files = [BUNDLE_FILE_NAMES.find((name) => existsSync(path.join(bundleRoot, name))) ?? BUNDLE_FILE_NAMES[0]!, ...rootIncludedFiles(bundleRoot, config.include)];
    const texts = await Promise.all(files.map(async (file) => ({ file: file.split(path.sep).join("/"), text: await readFile(path.join(bundleRoot, file), "utf8") })));
    const written = new WrittenBundle("new", texts, (text, target) => String(new VariableFiller(config, target).text(text)));
    for (const target of targets) {
      if (inDoubt.size === 0) break;
      const jobs = new Set(inDoubt.values());
      // The other jobs only have to be there, for a task that runs one: their tasks aren't checked again.
      const deployed = Object.entries(resourcesOnTarget({ config, written }, target).jobs ?? {}).map(([job, settings]) => [job, jobs.has(job) ? settings : { ...(settings as object), tasks: [] }]);
      const onTarget = await findingsOf({ ...config, resources: { jobs: Object.fromEntries(deployed) } } as ParsedBundleConfig);
      const there = new Set(onTarget.map(mistakeOf));
      const otherMistakes = new Set(onTarget.filter((issue) => !asWritten.has(mistakeOf(issue))).map(placeOf));
      for (const issue of [...inDoubt.keys()]) {
        if (there.has(mistakeOf(issue)) || (REPLACED_BY_TARGETS.has(issue.kind) && otherMistakes.has(placeOf(issue)))) inDoubt.delete(issue);
      }
    }
  } catch {
    return found;
  }
  return found.filter((issue) => !inDoubt.has(issue));
}
