import type { YamlLocation } from "./sourceLocations.js";
import { suggestName } from "./nameSuggestion.js";
import { wordFormMistakes, type WordFormMistake } from "./referenceWordForms.js";
import { DATE_ARITHMETIC_EXAMPLE, dateArithmeticMistakes, type DateArithmeticMistake } from "./dateArithmetic.js";
import { unquotedReferences } from "./referenceBackticks.js";
import { TASK_PAYLOAD_KEYS } from "./resources/task.js";
import {
  dependencyLocation,
  jobLists,
  keyOf,
  list,
  located,
  locator,
  record,
  taskIdOf,
  type JobStructureFinding,
  type JobStructureOptions,
  type SourceFile,
} from "./jobStructure.js";

/**
 * Job settings that `bundle validate` accepts and the Jobs service rejects at `bundle deploy`
 * (#237). Each was deployed on Databricks CLI v1.28.0 (2026-11-25), broken and working, as a
 * new job and as an edit of a deployed one. Checked in the jobs as the CLI resolved them, so a
 * picked target's settings count; a value the preview leaves as `${...}` is not judged.
 */

type Locate = Map<SourceFile, ReturnType<typeof locator>>;

const TRIGGER_FIELDS = ["schedule", "trigger", "continuous"] as const;
/** The most entries `triggers` can have: deploy fails with "A job cannot have more than 5 triggers." */
const MAX_TRIGGERS = 5;
/**
 * The trigger types with wait times, and the shortest Databricks takes (#1402). 0 deploys, as no
 * wait at all. `model` has the same fields, but is a private preview that couldn't be tested.
 */
const TIMED_TRIGGERS = ["file_arrival", "table_update"] as const;
const TRIGGER_TIMES = ["min_time_between_triggers_seconds", "wait_after_last_change_seconds"] as const;
const MIN_TRIGGER_SECONDS = 60;
/** Deploy refuses any other character, letters outside A-Z included ("café" fails). */
const TASK_KEY = /^[A-Za-z0-9_-]+$/;
const PARAMETER_NAME = /^[A-Za-z0-9_.-]+$/;
const OUTCOMES = ["true", "false"];
/** Deploy refuses a longer key: "The provided task key (of 101 characters) exceeds the maximum allowed length of 100 characters." */
const TASK_KEY_MAX = 100;
/** Deploy refuses longer inline inputs: "Invalid inputs: cannot exceed 5000 characters". */
export const FOR_EACH_INPUTS_MAX = 5000;

const unresolved = (value: string) => value.includes("${");
const WHOLE_DYNAMIC_REFERENCE = /^\s*\{\{[^{}]+\}\}\s*$/;
const EMBEDDED_DYNAMIC_REFERENCE = /\{\{[^{}]+\}\}/;
const EMBEDDED_REFERENCE_PROBLEM = "contains a dynamic reference inside the JSON list";
const quoted = (names: readonly string[]) =>
  names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Shortened for a title: a 101-character key would fill the row. */
const shortKey = (key: string) => (key.length > 24 ? `${key.slice(0, 24)}…` : key);

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isSet = (value: unknown): boolean => value !== undefined && value !== null;

/**
 * Two values merged as the CLI merges tasks that share a key (libs/dyn/merge): maps key by
 * key, lists joined end to end, anything else replaced by the later value.
 */
function mergeValues(earlier: unknown, later: unknown): unknown {
  if (earlier === undefined || earlier === null) return later;
  if (later === undefined || later === null) return earlier;
  if (Array.isArray(earlier) && Array.isArray(later)) return [...earlier, ...later];
  if (isMap(earlier) && isMap(later)) {
    const out: Record<string, unknown> = { ...earlier };
    for (const [key, value] of Object.entries(later)) out[key] = key in out ? mergeValues(out[key], value) : value;
    return out;
  }
  return later;
}

/** A scalar as the CLI reads it, or undefined when it isn't one. */
const scalar = (value: unknown): string | undefined =>
  typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : undefined;

/**
 * Where a job's field is written: the picked target's copy first, else the job's own. A job
 * field written in several places points at the target's, since that is the one added last.
 */
function jobFieldLocation(
  files: SourceFile[],
  locate: Locate,
  jobKey: string,
  field: string,
  options: JobStructureOptions,
): { location: YamlLocation; fromTarget: boolean } | undefined {
  const target = options.activeTarget;
  for (const fromTarget of target ? [true, false] : [false]) {
    for (const file of files) {
      const path = fromTarget
        ? ["targets", target!, "resources", "jobs", jobKey, field]
        : ["resources", "jobs", jobKey, field];
      const location = locate.get(file)!(path, "key");
      if (location) return { location, fromTarget };
    }
  }
  return undefined;
}

/**
 * Where a trigger's time is written: in `trigger`, or in the entry of `triggers` that has this
 * value. A target's entries come after the job's own, so an entry's position isn't its place.
 */
function triggerTimeLocation(
  files: SourceFile[],
  locate: Locate,
  jobKey: string,
  field: "trigger" | "triggers",
  setting: readonly [type: string, time: string],
  seconds: string,
  options: JobStructureOptions,
): YamlLocation | undefined {
  for (const target of options.activeTarget ? [options.activeTarget, undefined] : [undefined]) {
    for (const file of files) {
      const doc = record(file.doc);
      const root = target ? record(record(doc.targets)[target]) : doc;
      const written = record(record(record(root.resources).jobs)[jobKey])[field];
      const index = list(written).findIndex((entry) =>
        keyOf(record(record(entry)[setting[0]])[setting[1]], target ?? options.activeTarget, options) === seconds);
      if (field === "triggers" && index === -1) continue;
      const path = [...(target ? ["targets", target] : []), "resources", "jobs", jobKey, field, ...(field === "triggers" ? [index] : []), ...setting];
      const location = locate.get(file)!(path, "key");
      if (location) return location;
    }
  }
  return jobFieldLocation(files, locate, jobKey, field, options)?.location;
}

/**
 * Where a task's field is written: the picked target's copy of the task first, else the job's
 * own. Of tasks that share a key, the last one setting the field, as its value is the one kept.
 */
function taskFieldLocation(
  files: SourceFile[],
  locate: Locate,
  jobKey: string,
  taskKey: string,
  field: (string | number)[],
  options: JobStructureOptions,
  sides: readonly boolean[] = [true, false],
  /**
   * The text of the list item at the end of `field`. A list that several definitions of the
   * task add to is merged, so its index matches none of the lists as written; the item is
   * found by its resolved text there instead. A definition whose list lacks it is skipped.
   */
  listItem?: string,
): YamlLocation | undefined {
  for (const fromTarget of sides) {
    let last: YamlLocation | undefined;
    for (const file of files) {
      for (const tasks of jobLists(file.doc, "tasks")) {
        if (tasks.jobKey !== jobKey || (tasks.target !== undefined) !== fromTarget) continue;
        if (fromTarget && tasks.target !== options.activeTarget) continue;
        const target = tasks.target ?? options.activeTarget;
        for (const [index, task] of tasks.items.entries()) {
          if (taskIdOf(record(task).task_key, target, options) !== taskKey) continue;
          let at = field;
          if (listItem !== undefined) {
            const listPath = field.slice(0, -1);
            const written = listPath.reduce<unknown>((node, key) => record(node)[String(key)], task);
            if (typeof written === "string" && unresolved(written)) {
              const resolved = keyOf(written, target, options);
              if (!resolved?.startsWith("[")) continue;
              try {
                if (!list(JSON.parse(resolved)).includes(listItem)) continue;
              } catch {
                continue;
              }
              at = listPath;
            } else {
              const found = list(written).findIndex((item) => keyOf(item, target, options) === listItem);
              if (found < 0) continue;
              at = [...listPath, found];
            }
          }
          last = locate.get(file)!([...tasks.path, index, ...at]) ?? last;
        }
      }
    }
    if (last) return last;
  }
  return undefined;
}

/**
 * Where a parameter that reads `{{input.<key>}}` is written. If the source of a merged list item
 * cannot be identified, point at the loop inputs instead of an unrelated parameter.
 */
function inputKeyLocation(
  files: SourceFile[],
  locate: Locate,
  jobKey: string,
  taskKey: string,
  field: (string | number)[],
  text: string,
  options: JobStructureOptions,
): YamlLocation | undefined {
  if (typeof field[field.length - 1] !== "number") return taskFieldLocation(files, locate, jobKey, taskKey, field, options);
  return taskFieldLocation(files, locate, jobKey, taskKey, field, options, undefined, text) ??
    taskFieldLocation(files, locate, jobKey, taskKey, ["for_each_task", "inputs"], options);
}

/** Where a job cluster's field is written: the picked target's copy first, else the job's own. */
function jobClusterFieldLocation(
  files: SourceFile[],
  locate: Locate,
  jobKey: string,
  clusterKey: string,
  field: (string | number)[],
  options: JobStructureOptions,
): YamlLocation | undefined {
  for (const fromTarget of [true, false]) {
    let last: YamlLocation | undefined;
    for (const file of files) {
      for (const clusters of jobLists(file.doc, "job_clusters")) {
        if (clusters.jobKey !== jobKey || (clusters.target !== undefined) !== fromTarget) continue;
        if (fromTarget && clusters.target !== options.activeTarget) continue;
        for (const [index, cluster] of clusters.items.entries()) {
          if (record(cluster).job_cluster_key !== clusterKey) continue;
          last = locate.get(file)!([...clusters.path, index, ...field]) ?? last;
        }
      }
    }
    if (last) return last;
  }
  return undefined;
}

/** Where a job parameter's `field` is written: the picked target's list first, else the job's own. */
function parameterLocation(
  files: SourceFile[],
  locate: Locate,
  jobKey: string,
  name: string,
  options: JobStructureOptions,
  field: "name" | "default" = "name",
): YamlLocation | undefined {
  for (const fromTarget of [true, false]) {
    for (const file of files) {
      for (const parameters of jobLists(file.doc, "parameters")) {
        if (parameters.jobKey !== jobKey || (parameters.target !== undefined) !== fromTarget) continue;
        if (fromTarget && parameters.target !== options.activeTarget) continue;
        const target = parameters.target ?? options.activeTarget;
        const index = parameters.items.findIndex((item) => keyOf(record(item).name, target, options) === name);
        const found = index >= 0 ? locate.get(file)!([...parameters.path, index, field]) : undefined;
        if (found) return found;
      }
    }
  }
  return undefined;
}

/**
 * Why a `for_each_task.inputs` string is not what deploy accepts, or undefined when it is.
 * Deploy takes a JSON array of plain values (strings, numbers, true or false, mixed freely)
 * or of objects, not both; a `null` item or a list inside the list is refused. `[]` deploys.
 */
export function forEachInputsProblem(inputs: string): string | undefined {
  if (WHOLE_DYNAMIC_REFERENCE.test(inputs)) return undefined;
  if (EMBEDDED_DYNAMIC_REFERENCE.test(inputs)) return EMBEDDED_REFERENCE_PROBLEM;
  let parsed: unknown;
  try {
    parsed = JSON.parse(inputs);
  } catch {
    return "is not valid JSON";
  }
  if (!Array.isArray(parsed)) return "is not a JSON array";
  if (parsed.some((item) => Array.isArray(item))) return "has a list inside the list";
  if (parsed.some((item) => item === null)) return "has null in the list";
  const objects = parsed.filter((item) => typeof item === "object").length;
  if (objects > 0 && objects < parsed.length) return "mixes objects with plain values";
  return undefined;
}

/**
 * Keys present in every item of a deployable literal array of objects. Unresolved inputs
 * and arrays that deployment rejects cannot be checked for missing keys at run time.
 */
function commonForEachItemKeys(inputs: unknown): Set<string> | undefined {
  if (typeof inputs !== "string" || inputs.length > FOR_EACH_INPUTS_MAX ||
      unresolved(inputs) || EMBEDDED_DYNAMIC_REFERENCE.test(inputs)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(inputs);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isMap)) return undefined;
  return new Set(Object.keys(parsed[0]!).filter((key) => parsed.every((item) => Object.hasOwn(item, key))));
}

/** `{{input.<key>}}` written with no spaces and one plain key (live, CLI v1.31.0, #928). */
const INPUT_KEY_REFERENCE = /\{\{input\.([A-Za-z0-9_-]+)\}\}/g;
// Suggestions are offered as plain references, which cannot include punctuation such as dots.
const PLAIN_INPUT_KEY = /^[A-Za-z0-9_]+$/;

/**
 * `{{job.parameters.x}}`, `{{job.parameters.[x]}}` and ``{{job.parameters.`x`}}``, spaces
 * inside the braces allowed. The name is what deploy looks up; a dot in it, even in brackets,
 * is never found. An unknown name in backticks fails deploy too (live, CLI v1.31.0, #926).
 */
const JOB_PARAMETER_REFERENCE = /\{\{\s*job\.parameters\.(?:\[([^\]]*)\]|`([^`]*)`|([A-Za-z0-9_.-]+))\s*\}\}/g;

/**
 * `{{job.parameters.a.b}}` with no spaces or brackets: the only dotted form whose Run Job
 * failure was seen live (#939). Spaced and bracketed forms are left to the other checks. With a
 * hyphen, as in `a-b.c`, it is only text and the reference itself fails nothing (live, #1124).
 */
const PLAIN_DOTTED_JOB_PARAMETER = /\{\{job\.parameters\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)\}\}/g;

/**
 * `{{job.parameter.x}}` in a Run Job value, "parameter" without the s, alone or inside other
 * text, also in a loop's inner task. Deploy passes and the run fails "while resolving
 * references", whether or not the job declares x (live, CLI v1.30.0, two runs each, #790).
 * Spaced and bracketed forms weren't tested and aren't matched. Other unfamiliar brace text,
 * such as `{{not_a_reference}}`, is passed on literally and is not reported.
 */
const SINGULAR_JOB_PARAMETER = /\{\{job\.parameter\.([A-Za-z0-9_-]+)\}\}/;

/**
 * A Databricks reference in a `run_job_task.notebook_params` value, which deploy refuses there
 * (#940). Text in braces that isn't one, such as `{{not_a_reference}}`, deploys (live, CLI v1.32.0).
 */
const NOTEBOOK_PARAMS_REFERENCE = /\{\{\s*(?:(?:job|tasks?|workspace)\.[^{}]+|input(?:\.[^{}]+)?)\}\}/;

/**
 * The job parameter names a text refers to, in order. A hyphen outside backticks makes it plain
 * text to Databricks, so it names none (live, CLI v1.32.0, #1124): `unquotedReferences` has those.
 */
export function jobParameterReferences(text: string): string[] {
  return [...text.matchAll(JOB_PARAMETER_REFERENCE)]
    .filter((match) => match[2] !== undefined || !(match[1] ?? match[3]!).includes("-"))
    .map((match) => match[1] ?? match[2] ?? match[3]!);
}

/**
 * `{{tasks.<key>.<field>}}`, the key and each part of the field bare or in backticks: the
 * field is `run_id`, `result_state`, `values.x`, `output.first_row.total` and so on.
 */
const TASK_REFERENCE = /\{\{\s*tasks\.(?:`([\w-]+)`|([\w-]+))\.((?:`[^`]*`|[\w-]+)(?:\.(?:`[^`]*`|[\w-]+))*)\s*\}\}/g;

/** `{{input}}` and `{{input.<key>}}`, a for-each iteration's value (live, CLI v1.31.0, #928). */
const INPUT_REFERENCE = /\{\{\s*input(?:\.[^{}]*?)?\s*\}\}/;

/**
 * The fields of a task that deploy only allows downstream of it: how it ran (live, #927), and the
 * table an AI Function task wrote (live, #1214). Task values have their own check.
 */
const DOWNSTREAM_ONLY_FIELDS = new Set(["result_state", "error_code", "run_id", "output.table_name"]);

/** Every task `taskKey` runs after, or undefined when a dependency's key can't be told offline. */
function upstreamTasks(taskKey: string, keyed: Map<string, Record<string, unknown>>, options: JobStructureOptions): Set<string> | undefined {
  const seen = new Set<string>();
  const queue = [taskKey];
  while (queue.length > 0) {
    const task = keyed.get(queue.pop()!);
    const dependsOn = task?.depends_on;
    if (dependsOn !== undefined && dependsOn !== null && !Array.isArray(dependsOn)) return undefined;
    for (const dependency of list(dependsOn)) {
      const key = keyOf(record(dependency).task_key, options.activeTarget, options);
      if (key === undefined) return undefined;
      if (!seen.has(key)) {
        seen.add(key);
        queue.push(key);
      }
    }
  }
  return seen;
}

/** Whether a target adds dependencies to the job: the structural preview doesn't apply them. */
function someTargetSetsDependencies(options: JobStructureOptions, jobKey: string): boolean {
  return Object.values(options.targets ?? {}).some((settings) =>
    list(record(record(record(record(settings).resources).jobs)[jobKey]).tasks).some((task) => record(task).depends_on !== undefined));
}

const ORDERING_OPERATORS = new Set(["GREATER_THAN", "GREATER_THAN_OR_EQUAL", "LESS_THAN", "LESS_THAN_OR_EQUAL"]);

/**
 * The text Databricks reads as a number in a greater or less than condition: what Java reads
 * as a double. Live, CLI v1.31.0, 2026-12-11 (#919): `NaN`, `Infinity`, `.5`, `5.`, `5d`, `5f`,
 * `0x1p3` and spaces around it are accepted; `nan`, `inf`, `5L`, `0x10`, `1_000` and `1,000` are not.
 */
const JAVA_NUMBER =
  /^[\u0000-\u0020]*[+-]?(?:NaN|Infinity|(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|0[xX](?:[0-9a-fA-F]+(?:\.[0-9a-fA-F]*)?|\.[0-9a-fA-F]+)[pP][+-]?\d+)[fFdD]?)[\u0000-\u0020]*$/;

/**
 * A condition operand that is one job parameter and nothing else, bare, in brackets or in
 * backticks: live, all three read the parameter and fail the same way (CLI v1.31.0, #1070).
 * A dotted name in brackets fails deploy first, which job_parameter_reference_with_dot reports;
 * in backticks it deploys and the run fails like the others (live, #1070).
 */
const ONLY_JOB_PARAMETER = /^\{\{\s*job\.parameters\.(?:\[([^\]]*)\]|`([^`]*)`|([A-Za-z0-9_-]+))\s*\}\}$/;
const onlyJobParameterName = (text: string): string | undefined => {
  const match = ONLY_JOB_PARAMETER.exec(text);
  if (!match) return undefined;
  if (match[1]?.includes(".")) return undefined;
  return match[1] ?? match[2] ?? match[3];
};

/** Whether the text is written out, with no `{{...}}` or `${...}` to fill in later. */
const isLiteral = (text: string) => !text.includes("{{") && !text.includes("${");

/**
 * Whether this is the structural preview and a target changes one of these jobs: the preview
 * doesn't apply target settings, so a check that reads them would judge the wrong values (#1068).
 */
function previewMissesTargetJobs(options: JobStructureOptions, jobKeys: readonly string[]): boolean {
  return options.activeTarget === undefined && Object.values(options.targets ?? {}).some((settings) => {
    const jobs = record(record(record(settings).resources).jobs);
    return jobKeys.some((key) => Object.hasOwn(jobs, key));
  });
}

/** In the structural preview, only target overrides that can affect this reference matter. */
function targetChangesLoopReference(
  options: JobStructureOptions, jobKey: string, taskKey: string, field: (string | number)[],
): boolean {
  return options.activeTarget === undefined && Object.entries(options.targets ?? {}).some(([target, settings]) => {
    const tasks = record(record(record(record(settings).resources).jobs)[jobKey]).tasks;
    if (typeof tasks === "string") return true;
    return list(tasks).some((written) => {
      const task = record(written);
      const key = keyOf(task.task_key, target, options);
      const baseKey = keyOf(taskKey, target, options);
      if (key !== undefined && baseKey !== undefined && key !== baseKey) return false;
      const loop = record(task.for_each_task);
      if (typeof task.for_each_task === "string" || isSet(loop.inputs) || typeof loop.task === "string") return true;
      const inner = record(loop.task);
      if (Object.entries(inner).some(([name, value]) => name !== field[0] && name.endsWith("_task") && isSet(value))) return true;
      const payload = inner[String(field[0])];
      const parameters = record(payload)[String(field[1])];
      if (typeof payload === "string" || typeof parameters === "string") return true;
      // Explicit Spark Python lists are appended. Notebook parameter keys can be replaced.
      return field[0] === "notebook_task" && isSet(record(parameters)[String(field[2])]);
    });
  });
}

/**
 * Whether this is the structural preview and a preset may set the limit of a job that sets none:
 * development mode makes it 4, and `presets.jobs_max_concurrent_runs` its value, at the top level
 * or in a target (CLI v1.31.0). Mode may be written as `mode` in a target, or as `bundle.mode` at
 * the top level or in a target. The preview applies none of them, so it would judge the wrong
 * limit (#1068).
 */
function previewMissesConcurrentRunsPreset(options: JobStructureOptions): boolean {
  if (options.activeTarget !== undefined) return false;
  if (options.bundleMode === "development" || record(options.presets).jobs_max_concurrent_runs !== undefined) return true;
  return Object.values(options.targets ?? {}).some((settings) =>
    record(settings).mode === "development" ||
    record(record(settings).bundle).mode === "development" ||
    record(record(settings).presets).jobs_max_concurrent_runs !== undefined);
}

/** Whether a target sets a job's parameters: the structural preview doesn't apply them. */
/** The six ops `bundle validate` accepts (CLI 1.31.0 enum warning). */
const CONDITION_OPERATORS = new Set(["EQUAL_TO", "GREATER_THAN", "GREATER_THAN_OR_EQUAL", "LESS_THAN", "LESS_THAN_OR_EQUAL", "NOT_EQUAL"]);

/** A target writes this job, so the preview can't tell what deploy gets. */
function someTargetSetsJob(options: JobStructureOptions, jobKey: string): boolean {
  return Object.values(options.targets ?? {}).some(
    (settings) => record(record(record(settings).resources).jobs)[jobKey] !== undefined);
}

function someTargetSetsParameters(options: JobStructureOptions, jobKey: string): boolean {
  return Object.values(options.targets ?? {}).some(
    (settings) => record(record(record(record(settings).resources).jobs)[jobKey]).parameters !== undefined);
}

/**
 * Why deploy can't use a `run_job_task.job_id` written as a reference to the bundle's resources
 * (live, CLI v1.31.0, 2026-12-11, #938), or undefined when it can or that wasn't tested.
 */
function jobIdProblem(jobId: unknown, jobs: Record<string, unknown>, options: JobStructureOptions): { why: string; fails: string } | undefined {
  if (typeof jobId !== "string") return undefined;
  const reference = /^\$\{resources\.([^.{}$]+)\.([^.{}$]+)\.([^.{}$]+)\}$/.exec(jobId.trim());
  if (!reference) return undefined;
  const [, type, key, field] = reference as unknown as [string, string, string, string];
  if (type === "pipelines") return { why: "is a pipeline, not a job", fails: "with \"cannot parse \"<pipeline id>\" as int64\"" };
  // Not quoted: Databricks CLI v1.33.0 words this error differently from older versions (#1244).
  const notDefined = `because the bundle has no resources.${type}.${key}`;
  if (type === "job") return { why: `should start with resources.jobs, not resources.job`, fails: notDefined };
  if (type !== "jobs") return undefined;
  if (Object.hasOwn(jobs, key)) {
    return field === "name" ? { why: "is the job's name, not its ID", fails: "with \"cannot parse \"<job name>\" as int64\"" } : undefined;
  }
  // The preview may lack a job that a target or Python code adds.
  const addedElsewhere = options.pythonResources === true || (options.activeTarget === undefined &&
    Object.values(options.targets ?? {}).some((settings) => Object.hasOwn(record(record(record(settings).resources).jobs), key)));
  return addedElsewhere ? undefined : { why: `names no job in this bundle`, fails: notDefined };
}

/** `output.row` was only tested on a SQL task's output, so another task's stays quiet (#902). */
function wordFormTested(mistake: WordFormMistake, keyed: Map<string, Record<string, unknown>>): boolean {
  return mistake.wrong !== "row" || isMap(keyed.get(mistake.task ?? "")?.sql_task);
}

/** Names written in backticks, whose dotted form was not tested live: no dot finding for them. */
function backtickedJobParameterReferences(text: string): Set<string> {
  return new Set([...text.matchAll(JOB_PARAMETER_REFERENCE)].flatMap((match) => (match[2] !== undefined ? [match[2]] : [])));
}

/**
 * The task fields deploy checks for `{{job.parameters.x}}`, as seen live (CLI v1.28.0). A
 * run_job_task's `job_parameters` are checked separately as information, since callers can
 * supply names at runtime. A task's `description` deploys with any name, so it,
 * and fields not tested, are left out: a missing finding beats a wrong one.
 */
function referenceFields(task: Record<string, unknown>): { path: (string | number)[]; text: string }[] {
  const fields: { path: (string | number)[]; text: string }[] = [];
  const add = (path: (string | number)[], value: unknown) => {
    if (typeof value === "string") fields.push({ path, text: value });
  };
  const listOf = (path: [string, string]) =>
    list(record(task[path[0]])[path[1]]).forEach((value, index) => add([...path, index], value));
  const mapOf = (path: [string, string]) =>
    Object.entries(record(record(task[path[0]])[path[1]])).forEach(([key, value]) => add([...path, key], value));
  mapOf(["notebook_task", "base_parameters"]);
  add(["condition_task", "left"], record(task.condition_task).left);
  add(["condition_task", "right"], record(task.condition_task).right);
  listOf(["spark_python_task", "parameters"]);
  listOf(["python_wheel_task", "parameters"]);
  mapOf(["python_wheel_task", "named_parameters"]);
  mapOf(["sql_task", "parameters"]);
  listOf(["dbt_task", "commands"]);
  add(["for_each_task", "inputs"], record(task.for_each_task).inputs);
  // The only settings of an AI Function task deploy reads references in. In its instructions, labels,
  // schema and output they are plain text (live, CLI v1.33.0, 2026-12-24, #1214).
  const table = record(record(task.ai_function_task).delta_table);
  add(["ai_function_task", "delta_table", "table_name"], table.table_name);
  add(["ai_function_task", "delta_table", "input_column"], table.input_column);
  list(table.merge_key_columns).forEach((value, index) => add(["ai_function_task", "delta_table", "merge_key_columns", index], value));
  return fields;
}

/**
 * Whether a task value read at `path` (below `tasks.<key>.`, as `resources/task.ts` writes it)
 * is in a field `referenceFields` reads: there an unknown task is `unknown_task_reference`'s,
 * as deploy fails on it, so `task_value_unknown_task` leaves it alone (#926).
 */
export function isReferenceFieldPath(path: string): boolean {
  return /^(?:for_each_task\.task\.)?(?:notebook_task\.base_parameters\.[^.]+|condition_task\.(?:left|right)|(?:spark_python_task|python_wheel_task)\.parameters\[\d+\]|python_wheel_task\.named_parameters\.[^.]+|sql_task\.parameters\.[^.]+|dbt_task\.commands\[\d+\]|ai_function_task\.delta_table\.(?:table_name|input_column|merge_key_columns\[\d+\]))$|^for_each_task\.inputs$/.test(path);
}

/** How to write a date Databricks can work out, for each kind of mistake (#1216). */
function dateArithmeticFix({ corrected, parameter, nested }: DateArithmeticMistake): string {
  if (corrected) return `Write ${corrected}.`;
  if (parameter) return "Read the job parameter in the task's code and shift the date there: here only job.start_time and job.trigger.time can be shifted.";
  if (nested) return `Write the number itself, as in ${DATE_ARITHMETIC_EXAMPLE}, or work the date out in the task's code: the number can't be another reference.`;
  return `Write it like ${DATE_ARITHMETIC_EXAMPLE}: one + or -, a whole number, and years, months, weeks, days, hours or minutes.`;
}

/**
 * Dates that Databricks doesn't work out, in one value of a job. `reads` says what happens to a
 * reference it can't read there: a condition refuses it, everything else gets the text.
 */
function dateArithmeticFindings(text: string, reads: "text" | "condition" | "run_job", receiver: string): (Pick<JobStructureFinding, "title" | "fixHint" | "subject"> & { kind: "invalid_date_arithmetic" | "date_arithmetic_passed_as_text" })[] {
  return dateArithmeticMistakes(text).map((mistake) => {
    const { written, corrected, refusal } = mistake;
    const didYouMean = corrected ? ` Did you mean ${corrected}?` : "";
    const fix = dateArithmeticFix(mistake);
    if (refusal === undefined && reads !== "condition") {
      return {
        kind: "date_arithmetic_passed_as_text", subject: written,
        title: `${written} may be passed on as plain text, not as a date.${didYouMean}`,
        fixHint: `${fix} As written, deploy passes and ${receiver} gets this text instead of a date.`,
      };
    }
    const says = reads === "run_job"
      ? `Deploy passes, then ${receiver} fails with "Unexpected error while resolving references".`
      : `Deploy fails with "${refusal ?? `'${written}' is unknown.`}"`;
    return {
      kind: "invalid_date_arithmetic", subject: written,
      title: `${written} may make ${reads === "run_job" ? "the run" : "deploy"} fail: Databricks can't work out this date.${didYouMean}`,
      fixHint: `${fix} ${says}`,
    };
  });
}

/** A cluster that sets a worker count and autoscaling, of which Databricks keeps autoscale (#752). */
const bothSizes = (cluster: Record<string, unknown>) =>
  cluster.num_workers !== undefined && cluster.num_workers !== null && isMap(cluster.autoscale);
const BOTH_SIZES_HINT = "Keep num_workers for a fixed size, or autoscale for a size between min_workers and max_workers. With both, deploy passes and the worker count is dropped.";

/**
 * `${job.run_id}`, `${tasks.load.values.rows}`, `${input.x}`: a value Databricks fills in while the
 * job runs, in the brackets the CLI fills in at deploy. In a resource the CLI fills in only `bundle`,
 * `workspace`, `var`, `variables`, `artifacts` and `resources` (resolve_variable_references.go). It
 * takes the rest for a link to another resource and stops, in any text of a job. Validate prints
 * nothing. Live, two runs each: `job.parameters` on v1.28.0, v1.19.0 and v0.299.0 (#580), the others
 * on v1.34.0 and v0.299.0 (#1497).
 *
 * These four words are never a bundle setting. `workspace` is both, and any other word, such as the
 * shell's `${PATH}`, has no sure fix, so neither is here. A name is what the CLI takes for a
 * reference (libs/dyn/dynvar/ref.go); after another `$` it is text on purpose.
 */
const SEGMENT = String.raw`_*[\p{L}\p{N}](?:[\p{L}\p{N}_-]*[\p{L}\p{N}])?(?:\[\d+\])*`;
export const DOLLAR_RUN_TIME_REFERENCE = new RegExp(String.raw`(?<!\$)\$\{((?:job|tasks?|input)(?:\[\d+\])*(?:\.${SEGMENT})*)\}`, "gu");

/** Every text value in a job, with its path from the job, in written order. */
function textValues(value: unknown, path: (string | number)[] = []): { path: (string | number)[]; text: string }[] {
  if (typeof value === "string") return [{ path, text: value }];
  if (Array.isArray(value)) return value.flatMap((item, index) => textValues(item, [...path, index]));
  if (isMap(value)) return Object.entries(value).flatMap(([key, item]) => textValues(item, [...path, key]));
  return [];
}

/** Where a value at `path` in a job is written: the picked target's copy first, else the job's own. */
function jobValueLocation(
  files: SourceFile[],
  locate: Locate,
  jobKey: string,
  path: (string | number)[],
  options: JobStructureOptions,
): YamlLocation | undefined {
  const target = options.activeTarget;
  for (const prefix of [...(target ? [["targets", target]] : []), []]) {
    for (const file of files) {
      const found = locate.get(file)!([...prefix, "resources", "jobs", jobKey, ...path]);
      if (found) return found;
    }
  }
  return undefined;
}

const BUNDLE_JOB_ID_REF = /^\$\{resources\.jobs\.([^.}]+)\.id\}$/;

function nonnegativeInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value.trim())) return Number(value.trim());
  return undefined;
}

/**
 * Why Databricks refuses a Run Job task's older `notebook_params`, or undefined when it doesn't
 * (#940; live, CLI v1.32.0). One problem per task, the one hit first, as job_parameters fixes all.
 */
function legacyRunJobProblem(
  runJob: Record<string, unknown>,
  taskName: string,
  jobs: Record<string, unknown>,
): { kind: "run_job_notebook_params_reference" | "run_job_notebook_params_rejected"; title: string; fixHint: string; key?: string } | undefined {
  const notebookParams = Object.entries(record(runJob.notebook_params));
  if (notebookParams.length === 0) return undefined;
  for (const [key, value] of notebookParams) {
    const reference = typeof value === "string" ? NOTEBOOK_PARAMS_REFERENCE.exec(value)?.[0] : undefined;
    if (reference === undefined) continue;
    return {
      kind: "run_job_notebook_params_reference",
      key,
      title: `Move "${key}" from notebook_params to job_parameters: deploy may fail on ${reference}.`,
      fixHint: `Move all of this task's notebook_params to job_parameters, since a task can't use both. Deploy fails with "References can only be used in job parameters."`,
    };
  }
  if (Object.keys(record(runJob.job_parameters)).length > 0) {
    return {
      kind: "run_job_notebook_params_rejected",
      title: `Move notebook_params into job_parameters on task "${taskName}": the run may fail with both.`,
      fixHint: `Move each notebook_params entry to job_parameters, then remove notebook_params. Deploy passes, then the task fails with "job_parameters can not be used in combination with notebook_params."`,
    };
  }
  const child = typeof runJob.job_id === "string" ? BUNDLE_JOB_ID_REF.exec(runJob.job_id.trim())?.[1] : undefined;
  if (child === undefined || !Object.hasOwn(jobs, child) || list(record(jobs[child]).parameters).length === 0) return undefined;
  return {
    kind: "run_job_notebook_params_rejected",
    title: `Use job_parameters instead of notebook_params on task "${taskName}": job "${child}" has job parameters, so the run may fail.`,
    fixHint: `Move each notebook_params entry to job_parameters, then remove notebook_params. Deploy passes, then the task fails with "Cannot use legacy parameters (notebook_params, ...) because the job has job parameters configured. Use the 'job_parameters' field instead."`,
  };
}

const quotedList = (names: string[]) => names.map((name) => `"${name}"`).join(", ");

/** The fields that put a task on a cluster; with none, a task runs on serverless compute. */
const TASK_CLUSTER_FIELDS = ["job_cluster_key", "existing_cluster_id", "new_cluster"];

/**
 * Whether every target puts this task (or its for-each inner task) on a cluster. The structural
 * preview doesn't apply target settings, so a task that only targets give a cluster looks
 * serverless there; the CLI merges target tasks into base tasks by key.
 */
function everyTargetSetsCluster(options: JobStructureOptions, jobKey: string, taskKey: string, inner: boolean): boolean {
  const targets = Object.entries(options.targets ?? {});
  return targets.length > 0 && targets.every(([target, settings]) =>
    list(record(record(record(record(settings).resources).jobs)[jobKey]).tasks).some((written) => {
      const task = record(written);
      if (keyOf(task.task_key, target, options) !== taskKey) return false;
      const body = inner ? record(record(task.for_each_task).task) : task;
      return TASK_CLUSTER_FIELDS.some((key) => body[key] !== undefined);
    }));
}

/**
 * Whether a task has a task type: one of the known `*_task` keys with settings under it, a
 * known one whose value the preview leaves as `${...}`, or a `*_task` key this list does not
 * have yet (a newer type, which is `unknown_task_type`'s to report).
 */
function hasTaskType(task: Record<string, unknown>): boolean {
  return Object.entries(task).some(([key, value]) =>
    key.endsWith("_task") &&
    (isMap(value) || typeof value === "string" || !(TASK_PAYLOAD_KEYS as readonly string[]).includes(key)));
}

/**
 * Whether some target gives this task a type. The structural preview doesn't apply target
 * settings, and the CLI merges a target's task into the base task by key.
 */
function someTargetSetsTaskType(options: JobStructureOptions, jobKey: string, taskKey: string): boolean {
  return Object.entries(options.targets ?? {}).some(([target, settings]) =>
    list(record(record(record(record(settings).resources).jobs)[jobKey]).tasks).some((written) => {
      const task = record(written);
      return keyOf(task.task_key, target, options) === taskKey && hasTaskType(task);
    }));
}

/**
 * Whether the YAML as written gives this task a type, in the job or in the picked target. The CLI
 * leaves an empty one (`run_job_task: {}`) out of what it prints, so the resolved task alone
 * can't tell "no type" from "a type with nothing set", which fails for other reasons.
 */
function writtenTaskHasType(files: SourceFile[], options: JobStructureOptions, jobKey: string, taskKey: string): boolean {
  const tasksOf = (root: unknown) => list(record(record(record(record(root).resources).jobs)[jobKey]).tasks).map(record);
  return files.some((file) => {
    const doc = record(file.doc);
    return [
      ...tasksOf(doc).map((task) => [undefined, task] as const),
      ...(options.activeTarget !== undefined
        ? tasksOf(record(doc.targets)[options.activeTarget]).map((task) => [options.activeTarget, task] as const)
        : []),
    ].some(([name, task]) => keyOf(task.task_key, name, options) === taskKey && hasTaskType(task));
  });
}

export function findJobSettingProblems(
  jobs: Record<string, unknown>,
  files: SourceFile[],
  options: JobStructureOptions = {},
): JobStructureFinding[] {
  const findings: JobStructureFinding[] = [];
  const locate: Locate = new Map(files.map((file) => [file, locator(file)]));
  const target = options.activeTarget;

  for (const [jobKey, job] of Object.entries(jobs)) {
    const settings = record(job);

    // An empty `schedule: {}` counts: deploy still refuses it beside a trigger. A value the
    // preview leaves as a variable could resolve to nothing, so only a written map counts.
    const triggers = TRIGGER_FIELDS.filter((field) => {
      const value = settings[field];
      return typeof value === "object" && value !== null && !Array.isArray(value);
    });
    if (triggers.length > 1) {
      const places = triggers.flatMap((field) => {
        const found = jobFieldLocation(files, locate, jobKey, field, options);
        return found ? [found] : [];
      });
      // Point at the setting that made it two: a target's, else the one written last.
      const fromTarget = places.filter((place) => place.fromTarget);
      const at = (fromTarget.length ? fromTarget : places).sort((a, b) => a.location.line - b.location.line).at(-1);
      findings.push({
        kind: "multiple_job_triggers",
        jobKey,
        subject: triggers.join("+"),
        title: `Keep only one of ${quoted(triggers)} on job "${jobKey}": a job can have one, so deploy may fail.`,
        fixHint: `Remove all but one of them. Deploy fails with "Invalid trigger settings. One of 'schedule', 'trigger' or 'continuous' can be set."`,
        ...located(at?.location),
      });
    }

    const triggerKinds = ["periodic", "file_arrival", "table_update", "job_completion"].filter((field) => isMap(record(settings.trigger)[field]));
    if (triggerKinds.length > 1) {findings.push({
      kind: "multiple_trigger_types", jobKey, subject: triggerKinds.join("+"),
      title: `Job "${jobKey}" sets multiple trigger types: ${quoted(triggerKinds)}. Databricks may keep only one.`,
      fixHint: "Give each its own entry in the triggers list (Beta) to keep them all, or keep one type inside trigger. Validate, deploy and manual runs can succeed while the others are silently dropped.",
      ...located(jobFieldLocation(files, locate, jobKey, "trigger", options)?.location),
    });}

    for (const [field, entries] of [["trigger", [settings.trigger]], ["triggers", list(settings.triggers)]] as const) {
      const reported = new Set<string>();
      for (const [entry, type, time] of entries.flatMap((entry) => TIMED_TRIGGERS.flatMap((type) => TRIGGER_TIMES.map((time) => [entry, type, time] as const)))) {
        const seconds = keyOf(record(record(entry)[type])[time], target, options);
        // A whole number from the bundle: a value that isn't one is the CLI's to report.
        if (seconds === undefined || !/^-?\d+$/.test(seconds) || Number(seconds) === 0 || Number(seconds) >= MIN_TRIGGER_SECONDS) continue;
        const subject = `${field}.${type}.${time}:${seconds}`;
        if (reported.has(subject)) continue;
        reported.add(subject);
        findings.push({
          kind: "trigger_time_too_short",
          jobKey,
          subject,
          title: `Set ${time} to ${MIN_TRIGGER_SECONDS} or more on job "${jobKey}": it is ${seconds}, so deploy may fail.`,
          fixHint: `Use at least ${MIN_TRIGGER_SECONDS} seconds, or remove the line for no wait. Deploy fails with "it must be greater than 60 seconds", though 60 itself is accepted.`,
          ...located(triggerTimeLocation(files, locate, jobKey, field, [type, time], seconds, options)),
        });
      }
    }

    // The `triggers` list (beta, issue 261). Each rule passes validate and fails deploy with
    // the Jobs service's message, checked live on CLI v1.32.0. A list from a variable is not
    // judged: the preview can't tell how many entries it has.
    const triggerList = settings.triggers;
    if (Array.isArray(triggerList) && triggerList.length > 0) {
      const at = located(jobFieldLocation(files, locate, jobKey, "triggers", options)?.location);
      if (triggers.length > 0) {
        findings.push({
          kind: "triggers_with_legacy_trigger",
          jobKey,
          subject: triggers.join("+"),
          title: `Use either triggers or ${triggers.join(", ")} on job "${jobKey}": a job can't have both, so deploy may fail.`,
          fixHint: `Convert the legacy settings to triggers entries (with pause_status and sql_condition on the entry), or remove triggers. Deploy fails with "The 'triggers' field cannot be set together with any of 'schedule', 'trigger', or 'continuous'."`,
          ...at,
        });
      }
      if (triggerList.length > 1 && triggerList.some((entry) => isMap(record(entry).continuous))) {
        findings.push({
          kind: "continuous_trigger_combined",
          jobKey,
          subject: "continuous",
          title: `Keep the continuous trigger alone in triggers on job "${jobKey}": it can't be combined, so deploy may fail.`,
          fixHint: `Remove the other triggers, or the continuous one. Deploy fails with "A continuous trigger cannot be combined with any other trigger in 'triggers'."`,
          ...at,
        });
      }
      if (triggerList.length > MAX_TRIGGERS) {
        findings.push({
          kind: "too_many_triggers",
          jobKey,
          subject: String(triggerList.length),
          title: `Job "${jobKey}" has ${triggerList.length} triggers: a job can have at most ${MAX_TRIGGERS}, so deploy may fail.`,
          fixHint: `Remove triggers until ${MAX_TRIGGERS} are left. Deploy fails with "A job cannot have more than ${MAX_TRIGGERS} triggers."`,
          ...at,
        });
      }
    }

    const reportedNames = new Set<string>();
    for (const parameter of list(settings.parameters)) {
      const name = keyOf(record(parameter).name, target, options);
      if (name === undefined || name === "" || PARAMETER_NAME.test(name) || reportedNames.has(name)) continue;
      reportedNames.add(name);
      findings.push({
        kind: "invalid_job_parameter_name",
        jobKey,
        subject: name,
        title: `Rename job parameter "${name}": names can only use letters, digits, "-", "_" and ".", so deploy may fail.`,
        fixHint: `Use only the letters A to Z, digits, "-", "_" and ".": spaces and accented letters are refused. Deploy fails with "The specified parameter name contains an invalid character, only alphanumeric, -, _ and . characters are permitted."`,
        ...located(parameterLocation(files, locate, jobKey, name, options)),
      });
    }

    const parameterNames = list(settings.parameters).map((parameter) => keyOf(record(parameter).name, target, options));
    // A name the preview can't resolve could be any name: no reference can be called unknown.
    const namesKnown = typeof settings.parameters !== "string" && parameterNames.every((name) => name !== undefined);
    const known = parameterNames.filter((name): name is string => name !== undefined);

    for (const parameter of list(settings.parameters).map(record)) {
      const name = keyOf(parameter.name, target, options);
      const at = name === undefined ? undefined : parameterLocation(files, locate, jobKey, name, options, "default") ?? parameterLocation(files, locate, jobKey, name, options);
      for (const finding of typeof parameter.default === "string" ? dateArithmeticFindings(parameter.default, "text", "every task that reads it") : []) {
        findings.push({ ...finding, jobKey, subject: `${name ?? ""}:${finding.subject}`, ...located(at) });
      }
      const used = typeof parameter.default === "string" ? jobParameterReferences(parameter.default) : [];
      if (name === undefined || used.length === 0) continue;
      findings.push({
        kind: "job_parameter_in_default",
        jobKey,
        subject: name,
        title: `Remove {{job.parameters.${used[0]}}} from the default of job parameter "${name}": a default can't use another job parameter, so deploy may fail.`,
        fixHint: `Write the value itself in the default. Other references, such as {{job.id}}, are allowed. Deploy fails with "Invalid reference in job parameter '${name}': 'job.parameters.${used[0]}' is not allowed."`,
        ...located(at),
      });
    }

    // A job cluster with both sizes keeps autoscale, as a task's own cluster does (#752).
    for (const jobCluster of list(settings.job_clusters).map(record)) {
      const clusterKey = scalar(jobCluster.job_cluster_key);
      if (!clusterKey || !isMap(jobCluster.new_cluster) || !bothSizes(jobCluster.new_cluster)) continue;
      findings.push({
        kind: "cluster_setting_dropped",
        jobKey,
        subject: `job_clusters.${clusterKey}:num_workers+autoscale`,
        title: `Remove num_workers or autoscale from job cluster "${clusterKey}": Databricks may keep only autoscale.`,
        fixHint: BOTH_SIZES_HINT,
        ...located(jobClusterFieldLocation(files, locate, jobKey, clusterKey, ["new_cluster", "num_workers"], options)),
      });
    }

    // A task's value is found by its task key, as the task's place in the list can differ
    // between the job and a target.
    const reportedDollar = new Set<string>();
    for (const { path, text } of textValues(settings)) {
      for (const match of text.matchAll(DOLLAR_RUN_TIME_REFERENCE)) {
        const reference = match[1]!;
        const parameter = /^job\.parameters\.(.+)$/.exec(reference)?.[1];
        const name = parameter ?? reference;
        const task = path[0] === "tasks" && typeof path[1] === "number" ? record(list(settings.tasks)[path[1]]) : undefined;
        const taskKey = task ? keyOf(task.task_key, target, options) : undefined;
        const at = `${taskKey ?? ""}\u0000${name}`;
        if (reportedDollar.has(at)) continue;
        reportedDollar.add(at);
        const location = task && taskKey !== undefined
          ? taskFieldLocation(files, locate, jobKey, taskKey, path.slice(2), options)
          : jobValueLocation(files, locate, jobKey, path, options);
        findings.push({
          kind: "dollar_job_parameter_reference",
          jobKey,
          ...(task && typeof task.task_key === "string" ? { taskKey: task.task_key } : {}),
          subject: taskKey !== undefined ? `${taskKey}#${name}` : name,
          title: `Write {{${reference}}} instead of \${${reference}}: deploy may fail on the \${...} form.`,
          fixHint: `Write {{${reference}}}. Databricks fills it in when the job runs. Deploy fails with "invalid dependency \"\${${reference}}\", no such node \"\"" (older Databricks CLIs: "Reference to undeclared resource")${parameter === undefined ? "" : ", even when the job has that parameter"}. Validate doesn't report it.`,
          ...located(location),
        });
      }
    }

    const tasks = list(settings.tasks).map(record);
    // A task whose key the preview leaves as `${...}` goes by that text, so its other
    // settings are still checked; only its own key is not judged. Tasks sharing a key are
    // checked as the one task the CLI merges them into, the later settings winning.
    const keyed = new Map<string, Record<string, unknown>>();
    // The graph names a task by its key as written, `${var.key}` included, so a finding
    // keeps that name to stay on the task's box and in its job's list.
    const graphKeys = new Map<string, string>();
    for (const task of tasks) {
      const taskKey = taskIdOf(task.task_key, target, options);
      if (taskKey === undefined) continue;
      const earlier = keyed.get(taskKey);
      keyed.set(taskKey, earlier ? (mergeValues(earlier, task) as Record<string, unknown>) : task);
      if (!earlier) graphKeys.set(taskKey, String(task.task_key));
    }

    const knownTasks = tasks.flatMap((body) => [
      keyOf(body.task_key, target, options),
      ...(isMap(body.for_each_task) ? [keyOf(record(body.for_each_task.task).task_key, target, options)] : []),
    ]);
    const taskNamesKnown = !knownTasks.includes(undefined);
    const knownTaskNames = new Set(knownTasks);
    const dependenciesKnown = options.activeTarget !== undefined || !someTargetSetsDependencies(options, jobKey);

    for (const [taskKey, task] of keyed) {
      const graphKey = graphKeys.get(taskKey) ?? taskKey;
      const ownKey = keyOf(task.task_key, target, options);
      const inner = record(record(task.for_each_task).task);
      const innerKey = keyOf(inner.task_key, target, options);
      for (const [key, field] of [
        ...(ownKey !== undefined ? [[ownKey, ["task_key"]] as const] : []),
        ...(innerKey !== undefined ? [[innerKey, ["for_each_task", "task", "task_key"]] as const] : []),
      ] as const) {
        const wording =
          key === ""
            ? {
                title: `Give the task in job "${jobKey}" a task key: deploy may fail when it is empty.`,
                fixHint: `Add a name for the task, such as task_key: load_data. Deploy fails with "Missing required field: settings.tasks.task_key."`,
              }
            : key.length > TASK_KEY_MAX
              ? {
                  title: `Shorten task key "${shortKey(key)}": it has ${key.length} characters and the limit is ${TASK_KEY_MAX}, so deploy may fail.`,
                  fixHint: `Use ${TASK_KEY_MAX} characters or fewer, here and wherever the key is used, such as depends_on. Deploy fails with "The provided task key (of ${key.length} characters) exceeds the maximum allowed length of ${TASK_KEY_MAX} characters."`,
                }
              : TASK_KEY.test(key)
                ? undefined
                : {
                    title: `Rename task "${key}": task keys can only use letters, digits, "-" and "_", so deploy may fail.`,
                    fixHint: `Use only the letters A to Z, digits, "-" and "_", here and wherever the key is used, such as depends_on. Deploy fails with "Task key '${key}' contains an invalid character. Only alphanumeric, - and _ characters are permitted."`,
                  };
        if (!wording) continue;
        findings.push({
          kind: "invalid_task_key",
          jobKey,
          taskKey: graphKey,
          subject: field.length > 1 ? `${key}#inner` : key,
          ...wording,
          ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...field], options)),
        });
      }

      // A task with no task type (#988): validate passes and deploy stops with "No task defined
      // for <key>". Live on CLI v1.31.0, 2026-12-10, two runs each: a task with only a key, and
      // one whose notebook_path sits beside an empty notebook_task. In the preview a target may
      // still give it one, so then it is left alone, as is a type written with nothing under it.
      if (
        ownKey !== undefined && ownKey !== "" && !hasTaskType(task) &&
        !(target === undefined && someTargetSetsTaskType(options, jobKey, taskKey)) &&
        !writtenTaskHasType(files, options, jobKey, taskKey)
      ) {
        findings.push({
          kind: "task_without_type",
          jobKey,
          taskKey: graphKey,
          subject: ownKey,
          title: `Task "${ownKey}" has no task type, so deploy may fail.`,
          fixHint: `Give the task one task type, such as notebook_task, with its settings indented under it. Deploy fails with "No task defined for ${ownKey}".`,
          ...located(taskFieldLocation(files, locate, jobKey, taskKey, ["task_key"], options)),
        });
      }

      // A target's task settings join the base task's (#646), so a target that sets another task
      // type leaves the task with two. Deploy passes and Databricks keeps one: live on CLI
      // v1.28.0 it dropped notebook_task beside each other type tried. A for-each inner task too.
      for (const [prefix, body, name] of [
        [[], task, ownKey ?? taskKey],
        [["for_each_task", "task"], inner, innerKey ?? taskKey],
      ] as const) {
        const cluster = body.job_cluster_key !== undefined
          ? list(settings.job_clusters).map(record).find((item) => item.job_cluster_key === body.job_cluster_key)?.new_cluster
          : body.new_cluster;
        const version = record(cluster).spark_version;
        const major = typeof version === "string" ? /^(\d+)\./.exec(version)?.[1] : undefined;
        // Existing cluster settings and unresolved/new runtimes cannot establish its dependency mode.
        if (typeof body.environment_key === "string" && body.environment_key && !unresolved(body.environment_key) && major && Number(major) < 19) {findings.push({
          kind: "environment_on_legacy_compute", jobKey, taskKey: graphKey, subject: name,
          title: `Task "${name}" uses environment_key on classic Runtime ${version}, so deploy may fail.`,
          fixHint: "Use serverless compute, or classic compute with Environments mode enabled (Runtime 19 or later). Otherwise remove environment_key and configure task libraries.",
          ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "environment_key"], options)),
        });}
        const types = TASK_PAYLOAD_KEYS.filter((type) => type !== "for_each_task" || prefix.length === 0).filter((type) => isMap(body[type]));
        // Live, CLI v1.32.0 (#942): with two task types, multiple_task_types is the problem to fix first.
        if (types.length === 1 && types[0] === "run_job_task" &&
            typeof body.environment_key === "string" && body.environment_key && !unresolved(body.environment_key)) {
          findings.push({
            kind: "environment_on_run_job_task",
            jobKey,
            taskKey: graphKey,
            subject: name,
            title: `Remove environment_key from task "${name}": a Run Job task can't use it, so deploy may fail.`,
            fixHint: `Set the environment on the tasks of the job it runs. Deploy fails with "A task environment can only be provided for task ${name} using serverless compute or classic compute with environments mode enabled."`,
            ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "environment_key"], options)),
          });
        }
        if (types.length < 2) continue;
        const where = (sides: readonly boolean[]) =>
          types.map((type) => taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, type], options, sides)).find(Boolean);
        findings.push({
          kind: "multiple_task_types",
          jobKey,
          taskKey: graphKey,
          subject: `${types.join("+")}${prefix.length ? "#inner" : ""}`,
          title: `Keep one task type on task "${name}": it has ${quoted(types)}, and Databricks may run only one.`,
          fixHint: `Set the type in each target, or remove one. A target adds its task settings to the base task, so a new type doesn't replace the old one.`,
          // The type a target adds, which is what made it two; else the first one written.
          ...located(where([true]) ?? where([false])),
        });
      }

      // Two cluster settings that deploy, of which Databricks keeps one (#752; live on CLI v1.28.0,
      // two fresh deploys read back with `jobs get`, and a probe): beside a job_cluster_key a
      // task's own new_cluster is dropped, and beside autoscale num_workers is. Only a written
      // map counts, as a variable the preview leaves as text could resolve to anything.
      for (const [prefix, body, name] of [
        [[], task, ownKey ?? taskKey],
        ...(Object.keys(inner).length ? [[["for_each_task", "task"], inner, innerKey ?? taskKey] as const] : []),
      ] as const) {
        const suffix = prefix.length ? "#inner" : "";
        const onServerless = TASK_CLUSTER_FIELDS.every((key) => body[key] === undefined) &&
          ["notebook_task", "spark_python_task", "python_wheel_task", "spark_jar_task"].some((key) => isMap(body[key])) &&
          !(target === undefined && everyTargetSetsCluster(options, jobKey, ownKey ?? taskKey, prefix.length > 0));
        if (onServerless && Array.isArray(body.libraries) && body.libraries.length > 0) {
          findings.push({
            kind: "serverless_task_libraries", jobKey, taskKey: graphKey, subject: `libraries${suffix}`,
            title: `Move the libraries of task "${name}" to an environment: serverless tasks can't have them, so deploy may fail.`,
            fixHint: "Remove the task's libraries list. For Python script or wheel tasks, use an environment's dependencies and environment_key; for notebooks, install dependencies in the notebook environment.",
            ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "libraries"], options)),
          });
        }

        const jobClusterKey = scalar(body.job_cluster_key);
        if (jobClusterKey && isMap(body.new_cluster)) {
          findings.push({
            kind: "cluster_setting_dropped",
            jobKey,
            taskKey: graphKey,
            subject: `job_cluster_key+new_cluster${suffix}`,
            title: `Remove new_cluster or job_cluster_key from task "${name}": Databricks may keep only job_cluster_key.`,
            fixHint: `Keep job_cluster_key to run on job cluster "${jobClusterKey}", or new_cluster to run on the cluster written on the task. With both, deploy passes and the task runs on the job cluster.`,
            ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "new_cluster"], options)),
          });
        } else if (isMap(body.new_cluster) && bothSizes(body.new_cluster)) {
          findings.push({
            kind: "cluster_setting_dropped",
            jobKey,
            taskKey: graphKey,
            subject: `num_workers+autoscale${suffix}`,
            title: `Remove num_workers or autoscale from task "${name}"'s cluster: Databricks may keep only autoscale.`,
            fixHint: BOTH_SIZES_HINT,
            ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "new_cluster", "num_workers"], options)),
          });
        }
      }

      // A task can depend on the same task twice; each entry is its own finding, at its own line.
      const seen = new Map<string, number>();
      // Valid outcomes per condition task, to spot a task waiting on both (#918).
      const outcomesByCondition = new Map<string, { outcomes: Set<string>; location: ReturnType<typeof dependencyLocation> }>();
      for (const dependency of list(task.depends_on).map(record)) {
        const upstream = keyOf(dependency.task_key, target, options);
        const occurrence = upstream === undefined ? 0 : (seen.get(upstream) ?? 0);
        if (upstream !== undefined) seen.set(upstream, occurrence + 1);
        const outcome = scalar(dependency.outcome);
        // No outcome at all on a dependency on a condition: deploy rejects it (#945).
        if (upstream !== undefined && dependency.outcome === undefined) {
          const conditionTask = keyed.get(upstream);
          if (conditionTask && conditionTask.condition_task !== undefined && conditionTask.condition_task !== null) {
            findings.push({
              kind: "outcome_missing",
              dependency: { taskKey: String(dependency.task_key) },
              jobKey,
              taskKey: graphKey,
              subject: occurrence > 0 ? `${upstream}#${occurrence}` : upstream,
              title: `Add outcome "true" or "false" to the dependency on "${upstream}": it is an if/else task, so deploy may fail without one.`,
              fixHint: `Add outcome: "true" or outcome: "false" to the dependency. To run the task either way, make it depend on a task from each branch, with run_if: AT_LEAST_ONE_SUCCESS. Deploy fails with "The dependency on an if/else condition "${upstream}" does not specify an outcome."`,
              ...located(dependencyLocation(files, locate, jobKey, taskKey, upstream, options, "task_key", occurrence)),
            });
          }
          continue;
        }
        if (upstream === undefined || outcome === undefined || outcome === "" || unresolved(outcome)) continue;
        const upstreamTask = keyed.get(upstream);
        // A dependency on a task the job doesn't have is unknown_task_dependency's finding.
        if (!upstreamTask) continue;
        const subject = occurrence > 0 ? `${upstream}#${occurrence}` : upstream;
        const where = (field: "task_key" | "outcome") =>
          dependencyLocation(files, locate, jobKey, taskKey, upstream, options, field, occurrence);
        const location = where("outcome") ?? where("task_key");
        if (upstreamTask.condition_task === undefined || upstreamTask.condition_task === null) {
          findings.push({
            kind: "outcome_without_condition",
            jobKey,
            taskKey: graphKey,
            subject,
            title: `Remove outcome "${outcome}" from the dependency on "${upstream}": only an if/else condition task has an outcome, so deploy may fail.`,
            fixHint: `Remove the outcome line, or make the task depend on an if/else condition task. Deploy fails with "The dependency on a non-if/else condition "${upstream}" specifies an outcome "${outcome}". Outcomes can only be specified for if/else condition dependencies."`,
            ...located(location),
          });
        } else if (OUTCOMES.includes(outcome)) {
          const entry = outcomesByCondition.get(upstream) ?? { outcomes: new Set<string>(), location };
          entry.outcomes.add(outcome);
          // The second outcome written is where the mistake shows.
          if (entry.outcomes.size === 2) entry.location = location;
          outcomesByCondition.set(upstream, entry);
        } else {
          findings.push({
            kind: "invalid_outcome",
            dependency: { taskKey: String(dependency.task_key), outcome },
            jobKey,
            taskKey: graphKey,
            subject,
            title: `Change outcome "${outcome}" to "true" or "false": deploy may fail with any other value.`,
            fixHint: `Write outcome: "true" or outcome: "false". Deploy fails with "The dependency on task "${upstream}" specifies invalid outcome "${outcome}". Valid values are "true" and "false"".`,
            ...located(location),
          });
        }
      }

      for (const [upstream, { outcomes, location }] of outcomesByCondition) {
        if (outcomes.size < 2) continue;
        findings.push({
          kind: "depends_on_both_outcomes",
          jobKey,
          taskKey: graphKey,
          subject: upstream,
          title: `Depend on one outcome of "${upstream}" in task "${taskKey}": waiting on both, it may never run.`,
          fixHint: `Make the task depend on a task from each branch, with run_if: AT_LEAST_ONE_SUCCESS, to run it either way. Each run takes one outcome, so Databricks skips the task with "Excluded because its conditional dependency on ${upstream} was not met", and the run still succeeds.`,
          ...located(location),
        });
      }

      const inputs = record(task.for_each_task).inputs;
      // `{{job.parameters.x}}` and `{{tasks.x.values.y}}` are filled in when the job runs.
      if (typeof inputs === "string" && !unresolved(inputs) && !WHOLE_DYNAMIC_REFERENCE.test(inputs)) {
        const problem = forEachInputsProblem(inputs);
        const where = () => located(taskFieldLocation(files, locate, jobKey, taskKey, ["for_each_task", "inputs"], options));
        if (!problem && inputs.length > FOR_EACH_INPUTS_MAX) {
          findings.push({
            kind: "for_each_inputs_too_long",
            jobKey,
            taskKey: graphKey,
            subject: "inputs",
            title: `Shorten the inputs of task "${taskKey}": they have ${inputs.length} characters and the limit is ${FOR_EACH_INPUTS_MAX}, so deploy may fail.`,
            fixHint: `Use a shorter list, or split it between two for-each tasks. Deploy fails with "Invalid inputs: cannot exceed ${FOR_EACH_INPUTS_MAX} characters".`,
            ...where(),
          });
        }
        if (problem) {
          findings.push({
            kind: "for_each_inputs_not_array",
            jobKey,
            taskKey: graphKey,
            subject: "inputs",
            title: problem === EMBEDDED_REFERENCE_PROBLEM
              ? `Use one reference for the inputs of task "${taskKey}", instead of a reference inside a JSON list: deploy may fail.`
              : `Make the inputs of task "${taskKey}" a JSON array, like ["a", "b"]: it ${problem}, so deploy may fail.`,
            fixHint: problem === EMBEDDED_REFERENCE_PROBLEM
              ? 'Use inputs: "{{job.parameters.items}}" or inputs: "{{tasks.producer.values.items}}" as the whole value, or a JSON array of literal values without dynamic references inside.'
              : `Use all plain values (text, numbers, true or false) or all objects, with no null and no list inside. Deploy fails with "The JSON string in the inputs field should be an array of primitives or objects."`,
            ...where(),
          });
        }
      }

      const forEach = record(task.for_each_task);
      const concurrency = forEach.concurrency === undefined ? 1 : nonnegativeInt(forEach.concurrency);
      let parallelCalls = concurrency;
      // Concurrency is a ceiling: a literal list cannot start more calls than it has items.
      if (typeof inputs === "string") {
        try {
          const items: unknown = JSON.parse(inputs);
          if (Array.isArray(items) && concurrency !== undefined) parallelCalls = Math.min(concurrency, items.length);
        } catch {
          // Dynamic references have no known item count until the job runs.
        }
      }
      const childJobRef = typeof record(inner.run_job_task).job_id === "string"
        ? BUNDLE_JOB_ID_REF.exec(String(record(inner.run_job_task).job_id).trim())?.[1]
        : undefined;
      if (concurrency !== undefined && concurrency >= 1 && parallelCalls !== undefined && parallelCalls > 0 && childJobRef !== undefined && childJobRef in jobs &&
        !previewMissesTargetJobs(options, [jobKey, childJobRef]) &&
        !(record(jobs[childJobRef]).max_concurrent_runs === undefined && previewMissesConcurrentRunsPreset(options))) {
        const child = record(jobs[childJobRef]);
        if (record(child.queue).enabled === false) {
          const maxRuns = child.max_concurrent_runs === undefined ? 1 : nonnegativeInt(child.max_concurrent_runs);
          if (maxRuns !== undefined && parallelCalls > maxRuns) {
            findings.push({
              kind: "for_each_run_job_concurrency",
              jobKey,
              taskKey: graphKey,
              subject: childJobRef,
              title: maxRuns === 0
                ? `Raise max_concurrent_runs on job "${childJobRef}": its limit is 0, so calls from task "${taskKey}" are skipped and fail the loop.`
                : `Lower concurrency on task "${taskKey}" (${concurrency}) or turn queueing on for job "${childJobRef}": iterations past ${maxRuns} may be skipped and fail the loop.`,
              fixHint: maxRuns === 0
                ? `Raise max_concurrent_runs on "${childJobRef}" to at least 1 and allow enough runs for the loop's parallel calls. That job has max_concurrent_runs: 0 and queue.enabled: false, so all new runs are skipped.`
                : `Set concurrency to ${maxRuns} or less, raise max_concurrent_runs on "${childJobRef}", or enable queueing. That job allows ${maxRuns} concurrent ${maxRuns === 1 ? "run" : "runs"} with queue.enabled: false, so parallel calls from "${taskKey}" are skipped with MAXIMUM_CONCURRENT_RUNS_REACHED and the loop fails with "Some iterations failed".`,
              ...located(taskFieldLocation(files, locate, jobKey, taskKey, ["for_each_task", forEach.concurrency === undefined ? "inputs" : "concurrency"], options)),
            });
          }
        }
      }

      // A for-each task's inner task is checked too; deploy names the inner task.
      const checked = [
        { prefix: [] as string[], fields: referenceFields(task), runJob: record(task.run_job_task), name: ownKey ?? taskKey },
        ...(Object.keys(inner).length
          ? [{ prefix: ["for_each_task", "task"], fields: referenceFields(inner).filter((f) => f.path[0] !== "for_each_task"), runJob: record(inner.run_job_task), name: innerKey ?? taskKey }]
          : []),
      ];
      const reported = new Set<string>();
      // Databricks passes the reference on as text, and nothing says so (#1124).
      const passedAsText = (text: string, prefix: string[], path: (string | number)[], inTask: string) => {
        // A job parameter of the same name replaces the task's value, so its text is never used:
        // seen in a notebook, SQL and Run Job task; named_parameters weren't tested.
        const name = path.at(-1);
        if (typeof name === "string" && known.includes(name) && path[0] !== "ai_function_task") return;
        for (const { written, corrected } of unquotedReferences(text)) {
          // Outside a loop `{{input.x}}` has its own check.
          if (written.startsWith("input.") && prefix.length === 0) continue;
          const identity = `backticks\u0000${written}\u0000${prefix.length}`;
          if (reported.has(identity)) continue;
          reported.add(identity);
          findings.push({
            kind: "reference_needs_backticks",
            jobKey,
            taskKey: graphKey,
            subject: `${written}${prefix.length ? "#inner" : ""}`,
            title: `{{${written}}} may be passed on as plain text. Did you mean {{${corrected}}}?`,
            fixHint: `Write {{${corrected}}}: a name with a hyphen needs backticks. Without them, deploy passes and task "${inTask}" gets this text instead of the value.`,
            ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, ...path], options)),
          });
        }
      };
      const shiftedDates = (text: string, prefix: string[], path: (string | number)[], inTask: string) => {
        const name = path.at(-1);
        const reads = path[0] === "condition_task" ? "condition" : path[0] === "run_job_task" ? "run_job" : "text";
        for (const finding of dateArithmeticFindings(text, reads, `task "${inTask}"`)) {
          // The job parameter's value replaces the text, as for a missing backtick. Deploy still refuses the rest.
          if (finding.kind === "date_arithmetic_passed_as_text" && typeof name === "string" && known.includes(name)) continue;
          const identity = `date\u0000${finding.kind}\u0000${finding.subject}\u0000${prefix.length}`;
          if (reported.has(identity)) continue;
          reported.add(identity);
          findings.push({
            ...finding, jobKey, taskKey: graphKey, subject: `${finding.subject}${prefix.length ? "#inner" : ""}`,
            ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, ...path], options)),
          });
        }
      };
      // When task types conflict, the multiple_task_types finding explains the ambiguity.
      const innerTypes = Object.entries(inner).filter(([key, value]) => key.endsWith("_task") && isSet(value));
      const commonKeys = innerTypes.length === 1 ? commonForEachItemKeys(inputs) : undefined;
      const suggestedKeys = commonKeys ? [...commonKeys].filter((key) => PLAIN_INPUT_KEY.test(key)) : [];
      const availableKeys = suggestedKeys.slice(0, 5).map((name) => JSON.stringify(name)).join(", ");
      // An if/else task can't be a for-each task's inner task (#928).
      if (isMap(inner.condition_task)) {
        findings.push({
          kind: "condition_task_in_for_each",
          jobKey,
          taskKey: graphKey,
          subject: innerKey ?? taskKey,
          title: `Move the if/else task "${innerKey ?? taskKey}" out of the for-each task: deploy may fail.`,
          fixHint: `Put the condition before or after the loop, or do the test inside the loop's notebook. Deploy fails with "A task nested in a For each task cannot be an If/else condition task."`,
          ...located(taskFieldLocation(files, locate, jobKey, taskKey, ["for_each_task", "task", "condition_task"], options)),
        });
      }
      // Nor can another for-each task (#1401).
      if (isMap(inner.for_each_task)) {
        findings.push({
          kind: "for_each_task_in_for_each",
          jobKey,
          taskKey: graphKey,
          subject: innerKey ?? taskKey,
          title: `Move the for-each task "${innerKey ?? taskKey}" out of the for-each task: deploy may fail.`,
          fixHint: `Use one loop with an item for every combination, such as {"country": "uk", "day": "mon"}. Deploy fails with "A task nested in a For each task cannot be another For each task."`,
          ...located(taskFieldLocation(files, locate, jobKey, taskKey, ["for_each_task", "task", "for_each_task"], options)),
        });
      }
      // A for-each's inner task runs after what the loop runs after.
      const upstream = dependenciesKnown ? upstreamTasks(taskKey, keyed, options) : undefined;
      for (const { prefix, fields, runJob, name: inTask } of checked) {
        const badId = jobIdProblem(runJob.job_id, jobs, options);
        if (badId) {
          const written = String(runJob.job_id).trim();
          const jobKey_ = /^\$\{resources\.[^.]+\.([^.]+)\./.exec(written)?.[1] ?? "";
          const suggestion = suggestName(jobKey_, Object.keys(jobs));
          findings.push({
            kind: "run_job_unknown_job",
            jobKey,
            taskKey: graphKey,
            subject: `${written}${prefix.length ? "#inner" : ""}`,
            title: `job_id ${written} ${badId.why}, so deploy may fail.${suggestion && badId.why.startsWith("names no job") ? ` Did you mean "${suggestion}"?` : ""}`,
            fixHint: `Write \${resources.jobs.<job key>.id} with the key of a job in this bundle. Deploy fails ${badId.fails}.`,
            ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "run_job_task", "job_id"], options)),
          });
        }

        // Greater and less than compare numbers (#919).
        const condition = record((prefix.length ? inner : task).condition_task);
        // The CLI's own warnings for these need a real target (#916), so the preview checks them.
        // Live, CLI 1.31.0, 2026-12-14, 2 deploys each: any other op fails deploy; a missing
        // side deploys and runs as "" (a == missing took the false branch).
        if (prefix.length === 0 && (options.activeTarget === undefined || options.notCheckedByCli) && isMap(task.condition_task) && !someTargetSetsJob(options, jobKey)) {
          const op = condition.op;
          // A variable is checked as it resolves; one that can't be resolved offline is left alone.
          const opText = op === undefined || op === null ? undefined : String(op);
          const resolvedOp = opText !== undefined && unresolved(opText) ? options.resolve?.(opText, undefined) : opText;
          const opKnown = resolvedOp === undefined ? opText === undefined : !unresolved(resolvedOp);
          if (opKnown && (resolvedOp === undefined || !CONDITION_OPERATORS.has(resolvedOp))) {
            const written = resolvedOp;
            findings.push({
              kind: "condition_op_invalid",
              jobKey,
              taskKey: graphKey,
              subject: `${inTask}#op`,
              title: written === undefined
                ? "This condition has no op, so deploy may fail."
                : opText === written
                  ? `"${written}" isn't a condition op, so deploy may fail.`
                  : `${opText} is "${written}", which isn't a condition op, so deploy may fail.`,
              fixHint: `Use one of: ${[...CONDITION_OPERATORS].join(", ")}. Letter case and spaces count. Deploy fails with "Missing required field: settings.tasks.task.condition_task.op".`,
              ...located(taskFieldLocation(files, locate, jobKey, taskKey, written === undefined ? ["condition_task"] : ["condition_task", "op"], options)),
            });
          }
          for (const side of ["left", "right"] as const) {
            if (condition[side] !== undefined && condition[side] !== null) continue;
            findings.push({
              kind: "condition_operand_missing",
              jobKey,
              taskKey: graphKey,
              subject: `${inTask}#${side}`,
              title: `This condition has no ${side}, so it may compare against an empty value.`,
              fixHint: `Set ${side} to the value to compare. Deploy passes and the run uses "" for ${side}.`,
              ...located(taskFieldLocation(files, locate, jobKey, taskKey, ["condition_task"], options)),
            });
          }
        }
        if (prefix.length === 0 && ORDERING_OPERATORS.has(String(condition.op))) {
          for (const side of ["left", "right"] as const) {
            const operand = condition[side];
            if (typeof operand !== "string" && typeof operand !== "boolean") continue;
            const text = String(operand);
            const location = located(taskFieldLocation(files, locate, jobKey, taskKey, ["condition_task", side], options));
            // An empty operand written out is refused for being empty, which is another rule.
            if (text !== "" && isLiteral(text) && !JAVA_NUMBER.test(text)) {
              findings.push({
                kind: "condition_operand_not_number",
                jobKey,
                taskKey: graphKey,
                subject: `${inTask}#${side}`,
                title: `"${text}" is not a number, so deploy may fail: ${condition.op} compares numbers.`,
                fixHint: `Write a number, or use EQUAL_TO or NOT_EQUAL to compare text. Deploy fails with "Numeric operand \"${side}\" is not a valid number. Actual value: ${text}".`,
                ...location,
              });
              continue;
            }
            const name = onlyJobParameterName(text);
            if (name === undefined || (options.activeTarget === undefined && someTargetSetsParameters(options, jobKey))) continue;
            const value = list(settings.parameters).map(record).find((parameter) => parameter.name === name)?.default;
            // An empty default is a placeholder for a value passed when the job is run.
            if (typeof value !== "string" || value === "" || !isLiteral(value) || JAVA_NUMBER.test(value)) continue;
            findings.push({
              kind: "condition_default_not_number",
              jobKey,
              taskKey: graphKey,
              subject: `${inTask}#${side}`,
              title: `Job parameter "${name}" defaults to "${value}", which is not a number: the run may fail.`,
              fixHint: `Give "${name}" a number as its default, or use EQUAL_TO or NOT_EQUAL to compare text. A run that keeps the default fails with "Numeric operand \"${side}\" is not a valid number. Actual value: ${value}".`,
              ...location,
            });
          }
        }
        const legacy = legacyRunJobProblem(runJob, inTask, jobs);
        // A target may set the task again, which the structural preview doesn't apply.
        if (legacy && !(options.activeTarget === undefined && someTargetSetsTaskType(options, jobKey, taskKey))) {
          const { key, ...finding } = legacy;
          findings.push({
            ...finding,
            jobKey,
            taskKey: graphKey,
            subject: inTask,
            ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "run_job_task", "notebook_params", ...(key === undefined ? [] : [key])], options)),
          });
        }
        // A job parameter of the same name replaces the value before it is resolved, so a wrong
        // reference there never fails the run (live, CLI v1.33.0, 2026-12-23).
        const usedJobParameters = Object.entries(record(runJob.job_parameters)).filter(([key]) => !known.includes(key));
        // `{{job.parameter.x}}` (singular) deploys, then the run fails resolving it (#790).
        for (const [key, value] of usedJobParameters) {
          const name = typeof value === "string" ? SINGULAR_JOB_PARAMETER.exec(value)?.[1] : undefined;
          if (name === undefined) continue;
          findings.push({
            kind: "run_job_parameter_singular",
            jobKey,
            taskKey: graphKey,
            subject: `${key}${prefix.length ? "#inner" : ""}`,
            title: `Change {{job.parameter.${name}}} to {{job.parameters.${name}}}: without the "s", the run of task "${inTask}" may fail.`,
            fixHint: `Write {{job.parameters.${name}}}. Deploy passes, then the task fails with "Unexpected error while resolving references".`,
            ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "run_job_task", "job_parameters", key], options)),
          });
        }
        for (const [key, value] of Object.entries(record(runJob.job_parameters))) {
          if (typeof value !== "string") continue;
          passedAsText(value, prefix, ["run_job_task", "job_parameters", key], inTask);
          shiftedDates(value, prefix, ["run_job_task", "job_parameters", key], inTask);
        }
        // "value" for "values" and the like, passed to another job: deploy passes, the run fails (#902).
        for (const [key, value] of usedJobParameters) {
          if (typeof value !== "string") continue;
          for (const mistake of wordFormMistakes(value)) {
            // `{{job.parameter.x}}` here is run_job_parameter_singular, above.
            if (mistake.wrong === "parameter" || !wordFormTested(mistake, keyed)) continue;
            const identity = `run-job-word\u0000${mistake.written}\u0000${prefix.length}`;
            if (reported.has(identity)) continue;
            reported.add(identity);
            findings.push({
              kind: "run_job_reference_singular_plural",
              jobKey,
              taskKey: graphKey,
              subject: `${mistake.written}${prefix.length ? "#inner" : ""}`,
              title: `{{${mistake.written}}} may not exist. Did you mean {{${mistake.corrected}}}?`,
              fixHint: `Write "${mistake.right}" instead of "${mistake.wrong}". Deploy passes, then task "${inTask}" fails with "${mistake.runError}".`,
              ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "run_job_task", "job_parameters", key], options)),
            });
          }
        }
        // A dotted name passes deploy here, then the run fails, even when the caller declares it (#939).
        const dottedNames = new Set<string>();
        for (const [key, value] of usedJobParameters) {
          if (typeof value !== "string") continue;
          for (const [, name] of value.matchAll(PLAIN_DOTTED_JOB_PARAMETER)) {
            if (!name) continue;
            dottedNames.add(name);
            const identity = `run-job-dot\u0000${name}\u0000${prefix.length}`;
            if (reported.has(identity)) continue;
            reported.add(identity);
            findings.push({
              kind: "run_job_parameter_reference_with_dot",
              jobKey,
              taskKey: graphKey,
              subject: `${name}${prefix.length ? "#inner" : ""}`,
              title: `Use a job parameter name without a dot in {{job.parameters.${name}}}: the run of task "${inTask}" may fail.`,
              fixHint: `Rename the parameter, for example to "${name.replace(/\./g, "_")}". Deploy passes, then the task fails with "Unexpected error while resolving references", even when a parameter named "${name}" exists.`,
              ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "run_job_task", "job_parameters", key], options)),
            });
          }
        }
        // These references resolve against the caller, whose run can add undeclared names.
        // Destination keys are unrestricted and are deliberately not checked.
        if (namesKnown) {
          for (const [key, value] of Object.entries(record(runJob.job_parameters))) {
            if (typeof value !== "string") continue;
            for (const name of jobParameterReferences(value)) {
              if (known.includes(name) || dottedNames.has(name)) continue;
              const identity = `run-job\u0000${name}\u0000${prefix.length}`;
              if (reported.has(identity)) continue;
              reported.add(identity);
              const suggestion = suggestName(name, known);
              findings.push({
                kind: "run_job_parameter_not_declared",
                jobKey,
                taskKey: graphKey,
                subject: `${name}${prefix.length ? "#inner" : ""}`,
                title: `Job parameter "${name}" is not declared on this job; it may be supplied at runtime.`,
                fixHint: `Ensure the caller supplies "${name}" when starting job "${jobKey}", or declare it in this job's parameters. If it is missing when task "${inTask}" runs, the task fails while resolving the reference.${suggestion ? ` Check whether you meant "${suggestion}".` : ""}`,
                ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, "run_job_task", "job_parameters", key], options)),
              });
            }
          }
        }
        for (const { path, text } of fields) {
          // A date isn't a list, and a reference inside a loop's list has its own finding.
          if (path[0] !== "for_each_task") shiftedDates(text, prefix, path, inTask);
          // A condition and a loop's inputs are read at deploy, which fails on the text (#871, #1124).
          if (path[0] === "condition_task" || path[0] === "for_each_task") {
            const refused = path[0] === "condition_task" || WHOLE_DYNAMIC_REFERENCE.test(text) ? unquotedReferences(text) : [];
            for (const { corrected, names } of refused) {
              for (const { what, name } of names) {
                const kind = "task_reference_needs_quotes";
                const identity = what === "task key" ? name : `${what} ${name}`;
                if (reported.has(`${kind}:${identity}:${prefix.length}`)) continue;
                reported.add(`${kind}:${identity}:${prefix.length}`);
                findings.push({
                  kind, jobKey, taskKey: graphKey, subject: `${identity}${prefix.length ? "#inner" : ""}`,
                  title: `Quote ${what} "${name}" in this reference: deploy may reject the hyphen.`,
                  fixHint: `Use {{${corrected}}}: names containing hyphens need backticks in ${path[0] === "condition_task" ? "condition references" : "the inputs of a loop"}.`,
                  ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, ...path], options)),
                });
              }
            }
          } else {
            passedAsText(text, prefix, path, inTask);
          }

          const input = prefix.length === 0 ? INPUT_REFERENCE.exec(text)?.[0] : undefined;
          if (input !== undefined && !reported.has("input_outside_for_each")) {
            reported.add("input_outside_for_each");
            findings.push({
              kind: "input_outside_for_each",
              jobKey,
              taskKey: graphKey,
              subject: inTask,
              title: `Use ${input} only inside a for-each task: deploy may fail on task "${inTask}".`,
              fixHint: `Move the reference into the loop's inner task, or pass the value another way. Deploy fails with "{{input}} or {{input.<key>}} references are only allowed in nested task of a For each task."`,
              ...located(taskFieldLocation(files, locate, jobKey, taskKey, path, options)),
            });
          }

          // Each iteration reads its own item, so a key missing from any item fails that
          // iteration at run time (live, CLI v1.31.0, #928). Only notebook parameters and
          // Spark Python parameters were tested.
          const inputPath = path[0] === "notebook_task" && path[1] === "base_parameters" || path[0] === "spark_python_task";
          if (prefix.length > 0 && inputPath && commonKeys !== undefined && !targetChangesLoopReference(options, jobKey, taskKey, path)) {
            for (const match of text.matchAll(INPUT_KEY_REFERENCE)) {
              const key = match[1]!;
              // With a hyphen it is only text, which reference_needs_backticks reports (#1124).
              if (commonKeys.has(key) || key.includes("-")) continue;
              if (reported.has(`input_key_not_in_loop_items:${key}`)) continue;
              reported.add(`input_key_not_in_loop_items:${key}`);
              const suggestion = suggestName(key, suggestedKeys);
              findings.push({
                kind: "input_key_not_in_loop_items",
                jobKey,
                taskKey: graphKey,
                subject: `${key}#inner`,
                title: `Input key "${key}" may not be in every item of the loop.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
                fixHint: `Add "${key}" to every item${availableKeys ? ` or use a key present in every item, such as ${availableKeys}` : ""}. Keys are case sensitive. An iteration fails at run time with "Invalid reference: 'input.${key}'. Key '${key}' not found in the For each input." when its item has no "${key}".`,
                ...located(inputKeyLocation(files, locate, jobKey, taskKey, [...prefix, ...path], text, options)),
              });
            }
          }

          // How a task ran, and what it wrote, is only readable after it: deploy rejects the rest (#927, #1214).
          if (upstream !== undefined) {
            for (const match of text.matchAll(TASK_REFERENCE)) {
              const referenced = match[1] ?? match[2]!;
              const field = match[3]!;
              // A for-each inner task as the one read wasn't tested; an unquoted hyphen has its own finding.
              if (!DOWNSTREAM_ONLY_FIELDS.has(field) || !keyed.has(referenced) || upstream.has(referenced)) continue;
              // On another type of task, deploy refuses the field itself.
              if (field === "output.table_name" && !isMap(keyed.get(referenced)!.ai_function_task)) continue;
              if (match[2]?.includes("-") === true) continue;
              if (reported.has(`task_reference_not_upstream:${referenced}:${prefix.length}`)) continue;
              reported.add(`task_reference_not_upstream:${referenced}:${prefix.length}`);
              const own = referenced === taskKey && prefix.length === 0;
              findings.push({
                kind: "task_reference_not_upstream",
                jobKey,
                taskKey: graphKey,
                subject: `${referenced}${prefix.length ? "#inner" : ""}`,
                title: own
                  ? `Task "${inTask}" reads its own ${field}, so deploy may fail.`
                  : `Add "${referenced}" to depends_on: task "${inTask}" reads its ${field} without running after it, so deploy may fail.`,
                fixHint: own
                  ? `Read it from a task that runs after "${referenced}". Deploy fails with "Reference can only be used in a task that depends on task '${referenced}'."`
                  : `Add "${referenced}" to depends_on, or a task that runs after it. Deploy fails with "Task '${referenced}' must be a dependency of task '${inTask}'."`,
                ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, ...path], options)),
              });
            }
          }

          // Any field of a task that doesn't exist fails deploy, task values too, here and in
          // a notebook's parameters (#871, #926). An unquoted hyphen has its own finding, above.
          if (taskNamesKnown) {
            for (const match of text.matchAll(TASK_REFERENCE)) {
              const referenced = match[1] ?? match[2]!;
              const field = match[3]!;
              if (knownTaskNames.has(referenced)) continue;
              if (match[2]?.includes("-") === true) continue;
              // Nor is one with a hyphenated value key a reference: it is passed on as text, and deploy passes (#1124).
              if (path[0] !== "condition_task" && path[0] !== "for_each_task" && unquotedReferences(match[0]).length > 0) continue;
              const kind = "unknown_task_reference";
              if (reported.has(`${kind}:${referenced}:${prefix.length}`)) continue;
              reported.add(`${kind}:${referenced}:${prefix.length}`);
              const suggestion = suggestName(referenced, [...knownTaskNames].filter((name): name is string => name !== undefined));
              findings.push({
                kind, jobKey, taskKey: graphKey, subject: `${referenced}${prefix.length ? "#inner" : ""}`,
                title: `Task reference names "${referenced}", which is not in this job, so deploy may fail.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
                fixHint: `Use the task_key of a task in the same job. Deploy fails with "Invalid reference: 'tasks.${referenced}.${field}'. Task '${referenced}' does not exist."`,
                ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, ...path], options)),
              });
            }
          }

          for (const mistake of wordFormMistakes(text)) {
            // A task that isn't in the job is unknown_task_reference's, above.
            if (taskNamesKnown && mistake.written.startsWith("tasks.") && !knownTaskNames.has(mistake.task)) continue;
            if (!wordFormTested(mistake, keyed)) continue;
            const identity = `word\u0000${mistake.written}\u0000${prefix.length}`;
            if (reported.has(identity)) continue;
            reported.add(identity);
            findings.push({
              kind: "reference_singular_plural",
              jobKey,
              taskKey: graphKey,
              subject: `${mistake.written}${prefix.length ? "#inner" : ""}`,
              title: `{{${mistake.written}}} may not exist. Did you mean {{${mistake.corrected}}}?`,
              fixHint: `Write "${mistake.right}" instead of "${mistake.wrong}". Deploy fails with "${mistake.deployError}"`,
              ...located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, ...path], options)),
            });
          }

          const backticked = backtickedJobParameterReferences(text);
          for (const name of jobParameterReferences(text)) {
            const dotted = name.includes(".");
            if (dotted && backticked.has(name)) continue;
            if (!dotted && (!namesKnown || known.includes(name))) continue;
            const kind = dotted ? "job_parameter_reference_with_dot" : "unknown_job_parameter";
            if (reported.has(`${kind}\u0000${name}\u0000${prefix.length}`)) continue;
            reported.add(`${kind}\u0000${name}\u0000${prefix.length}`);
            const location = located(taskFieldLocation(files, locate, jobKey, taskKey, [...prefix, ...path], options));
            if (dotted) {
              findings.push({
                kind,
                jobKey,
                taskKey: graphKey,
                subject: `${name}${prefix.length ? "#inner" : ""}`,
                title: `Use a job parameter name without a dot in {{job.parameters.${name}}}: Databricks can't read the dot, so deploy may fail.`,
                fixHint: `Rename the parameter, for example to "${name.replace(/\./g, "_")}". Deploy fails with "Invalid reference: 'job.parameters.${name}'. 'parameters' is unknown.", even when a parameter named "${name}" exists, and in brackets too.`,
                ...location,
              });
              continue;
            }
            const suggestion = suggestName(name, known);
            findings.push({
              kind,
              jobKey,
              taskKey: graphKey,
              subject: `${name}${prefix.length ? "#inner" : ""}`,
              title: `Job parameter "${name}" may not exist.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
              fixHint: `Add "${name}" to job "${jobKey}"'s parameters${known.length ? `, or use one of ${quotedList(known)}` : ""}. Letter case counts. Deploy fails with "Reference 'job.parameters.${name}' in task '${inTask}' refers to an undefined job parameter '${name}'".`,
              ...location,
            });
          }
        }
      }
    }
  }
  return findings;
}
