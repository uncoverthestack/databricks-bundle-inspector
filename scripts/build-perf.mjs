// Builds the speed measurement (#823) into out/perf/run.cjs, with the Python parser's files
// next to it as the command-line tool has them.
import * as esbuild from "esbuild";
import { copyTreeSitterFiles } from "./tree-sitter-files.mjs";

await esbuild.build({
  entryPoints: ["src/test/perf/run.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: "out/perf/run.cjs",
  logLevel: "warning",
});
copyTreeSitterFiles("out/perf");
