/**
 * With no target picked, the checks read a job as the bundle writes it, before any target changes
 * it. What every target adds, such as a job parameter or a task, looked missing (#1291). Here each
 * target's own version of such a job is checked too, and a finding stays only if a target has it.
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
  "missing_file",
  "sql_parameter_not_set",
  "task_value_not_upstream",
  "unknown_environment_key",
  "unknown_job_parameter",
  "unknown_task_dependency",
  "unknown_task_reference",
  "widget_not_set",
]);

const jobOf = ({ kind, taskId }: InspectorIssue): string | undefined =>
  SUPPLIED_BY_TARGETS.has(kind) ? /^resources\.jobs\.([^.]+)\.tasks\./.exec(taskId ?? "")?.[1] : undefined;

/** The same mistake wherever it is written: a target can write the setting on a line of its own. */
const mistakeOf = ({ id, file, line, column }: InspectorIssue): string => id.replace(`:${file}:${line}:${column}`, "");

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

  try {
    const files = [BUNDLE_FILE_NAMES.find((name) => existsSync(path.join(bundleRoot, name))) ?? BUNDLE_FILE_NAMES[0]!, ...rootIncludedFiles(bundleRoot, config.include)];
    const texts = await Promise.all(files.map(async (file) => ({ file: file.split(path.sep).join("/"), text: await readFile(path.join(bundleRoot, file), "utf8") })));
    const written = new WrittenBundle("new", texts, (text, target) => String(new VariableFiller(config, target).text(text)));
    for (const target of targets) {
      if (inDoubt.size === 0) break;
      const jobs = new Set(inDoubt.values());
      const deployed = Object.entries(resourcesOnTarget({ config, written }, target).jobs ?? {}).filter(([job]) => jobs.has(job));
      const there = new Set((await findingsOf({ ...config, resources: { jobs: Object.fromEntries(deployed) } } as ParsedBundleConfig)).map(mistakeOf));
      for (const issue of [...inDoubt.keys()]) if (there.has(mistakeOf(issue))) inDoubt.delete(issue);
    }
  } catch {
    return found;
  }
  return found.filter((issue) => !inDoubt.has(issue));
}
