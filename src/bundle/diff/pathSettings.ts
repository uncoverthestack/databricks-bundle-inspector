import { PATH_CHECKS } from "../pathChecks.js";

export type PathKind = "path" | "dependency";

/**
 * The settings whose value the CLI counts from the file it is written in, and how it reads them:
 * always as a path, or only when a package name starts with `./` or `../`, on its own or after a pip
 * option. In any other setting `./x` is only text, so `./x` and `x` stay different there. An
 * integration test asks the CLI about every text setting in its schema, so a new one can't be missed.
 */
const KINDS: ReadonlyMap<string, PathKind> = new Map(
  Object.entries(PATH_CHECKS).flatMap(([type, entries]) =>
    entries.filter(({ fromBundleRoot }) => !fromBundleRoot).map(({ setting, dependency }): [string, PathKind] => [`${type}.${setting}`, dependency ? "dependency" : "path"])),
);

/** Whether a setting holds a path. `setting` has `[]` for a list item, as `tasks.[].notebook_task.notebook_path`. */
export function pathKind(type: string, setting: string): PathKind | undefined {
  return KINDS.get(`${type}.${setting}`);
}
