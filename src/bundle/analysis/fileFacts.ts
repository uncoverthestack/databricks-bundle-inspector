/**
 * Shared facts collected from a file's code. Each field is left out
 * when the reader found nothing or doesn't apply to the file's kind of task.
 */
export interface FileCodeFacts {
  widgetUsage?: import("../taskFileDetections.js").WidgetUsage;
  /** First line where the file reads widgets dynamically or passes dbutils.widgets (Item 8). */
  dynamicWidgetReadLine?: number;
  taskValueUsage?: import("../taskFileDetections.js").TaskValueUsage;
  runTargets?: import("../taskFileDetections.js").RunTarget[];
  /** Relative requirements files the notebook installs with `%pip install -r` (#937). */
  pipRequirements?: import("../taskFileDetections.js").PipRequirement[];
  /** The first cell a SQL warehouse can't run, here or in a notebook run with `%run` (#934). */
  nonSqlCell?: import("../taskFileDetections.js").NonSqlCellFound;
  sqlParameterMarkers?: Array<{ name: string; line: number }>;
  sqlTextParameters?: import("../taskFileDetections.js").SqlTextParameter[];
  qualifiedNames?: import("../taskFileDetections.js").QualifiedName[];
  /** Parameters the file's SQL uses in a schema's place, such as `IDENTIFIER(:s || '.t')` (#1000). */
  schemaParameters?: string[];
  /** Secrets whose scope isn't written in the code (issue 535). */
  runtimeSecrets?: import("../runtimeSecrets.js").RuntimeSecretRead[];
}

/** A source read that failed; absence of facts must not imply a clean check. */
export interface FileScanFailure {
  file: string;
  checks: string[];
  directory?: true;
}
