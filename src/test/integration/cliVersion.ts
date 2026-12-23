import { spawnSync } from "node:child_process";

const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";

/** Whether the CLI under test is this version or newer. */
export function cliIsAtLeast(...minimum: [number, number, number]): boolean {
  const output = spawnSync(cli, ["--version"], { encoding: "utf-8" });
  const version = `${output.stdout ?? ""}${output.stderr ?? ""}`.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1, 4).map(Number);
  if (!version) throw new Error(`Could not read the version of ${cli}`);
  for (let i = 0; i < 3; i++) if (version[i] !== minimum[i]) return version[i]! > minimum[i]!;
  return true;
}
