/**
 * Dynamic value references with a singular where Databricks has a plural, or the other way
 * round (#902). Each row is one wrong word in one place, with the only word that belongs
 * there; nothing is compared for likeness. Names people choose (task keys, value keys, job
 * parameters) are copied into the hint and never judged.
 *
 * Every row failed live, next to its correct form, which ran: Free Edition, CLI v1.32.0,
 * 2026-12-22, two runs each. `bundle validate` says nothing. In a Run Job task's
 * `job_parameters` deploy passes and the run fails; in the other task fields deploy fails.
 *
 * Names with a hyphen are left out: `{{tasks.my-load.value.rows}}` is no reference to Databricks,
 * which passes it on as text (two runs each, a notebook parameter and a Run Job value).
 */
interface WordForm {
  pattern: RegExp;
  wrong: string;
  right: string;
  /** The right reference, from the names in the match. */
  corrected: (first: string, second: string) => string;
  /** The part Databricks' deploy error calls unknown. */
  unknown: (first: string) => string;
}

const WORD_FORMS: readonly WordForm[] = [
  {
    // `{{task.name}}` is right for the task itself, so only `task.<key>.values.<key>` counts.
    pattern: /\{\{\s*task\.(\w+)\.values\.(\w+)\s*\}\}/g,
    wrong: "task",
    right: "tasks",
    corrected: (task, key) => `tasks.${task}.values.${key}`,
    unknown: (task) => task,
  },
  {
    pattern: /\{\{\s*tasks\.(\w+)\.value\.(\w+)\s*\}\}/g,
    wrong: "value",
    right: "values",
    corrected: (task, key) => `tasks.${task}.values.${key}`,
    unknown: () => "value",
  },
  {
    pattern: /\{\{\s*job\.trigger\.types\s*\}\}/g,
    wrong: "types",
    right: "type",
    corrected: () => "job.trigger.type",
    unknown: () => "trigger",
  },
  {
    pattern: /\{\{\s*tasks\.(\w+)\.output\.row\s*\}\}/g,
    wrong: "row",
    right: "rows",
    corrected: (task) => `tasks.${task}.output.rows`,
    unknown: () => "output",
  },
  {
    // In a Run Job value this one is `run_job_parameter_singular` (#790).
    pattern: /\{\{\s*job\.parameter\.(\w+)\s*\}\}/g,
    wrong: "parameter",
    right: "parameters",
    corrected: (name) => `job.parameters.${name}`,
    unknown: () => "parameter",
  },
];

/** The start of what Databricks says about `output.row` of a SQL task; the rest lists the other names. */
const OUTPUT_ROW_ERROR = "SQL File/ SQL Query tasks only support the 'output.rows', ...";

export interface WordFormMistake {
  /** The reference as Databricks reads it, without its spaces: `tasks.load.value.rows`. */
  written: string;
  corrected: string;
  wrong: string;
  right: string;
  /** The task the reference names; none for a job reference. */
  task: string | undefined;
  /** The message deploy, or the run of a Run Job task, stops with. */
  deployError: string;
  runError: string;
}

/** The mixed-up references in a text, in the order of the list above. */
export function wordFormMistakes(text: string): WordFormMistake[] {
  return WORD_FORMS.flatMap((form) =>
    [...text.matchAll(form.pattern)].map((match) => {
      const [whole, first = "", second = ""] = match;
      const written = whole.slice(2, -2).trim();
      const outputRow = form.wrong === "row";
      return {
        written,
        corrected: form.corrected(first, second),
        wrong: form.wrong,
        right: form.right,
        task: written.startsWith("task") ? first : undefined,
        deployError: outputRow ? OUTPUT_ROW_ERROR : `Invalid reference: '${written}'. '${form.unknown(first)}' is unknown.`,
        runError: outputRow ? OUTPUT_ROW_ERROR : "Unexpected error while resolving references",
      };
    }),
  );
}
