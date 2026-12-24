/** Writes docs/tested-rules.md from the probes: `npm run tested-rules:update`. */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadProbes } from "./probes.js";
import { testedRulesPage } from "./testedRules.js";

const root = path.resolve(__dirname, "../..");
const page = path.join(root, "docs/tested-rules.md");
writeFileSync(page, testedRulesPage(loadProbes(path.join(root, "src/test/liveRules/probes")), readFileSync(path.join(root, ".github/databricks-cli-version"), "utf8").trim()));
console.log(`Wrote ${path.relative(process.cwd(), page)}`);
