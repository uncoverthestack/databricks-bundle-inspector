// Builds the live rule probes runner (#650) into out/live-rules/run.cjs, and the comparison of
// two Databricks CLI versions (#744) into out/live-rules/runCliChanges.cjs, and what writes
// docs/tested-rules.md. See build-e2e.mjs for why it uses esbuild's JavaScript API.
import * as esbuild from "esbuild";

await esbuild.build({
  entryPoints: ["src/test/liveRules/run.ts", "src/test/liveRules/runCliChanges.ts", "src/test/liveRules/writeTestedRules.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outdir: "out/live-rules",
  outExtension: { ".js": ".cjs" },
  logLevel: "warning",
});
