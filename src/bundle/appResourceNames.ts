/**
 * An app's environment variable that takes its value from a resource the app doesn't have (#1528):
 * `value_from` under `config.env` in the bundle, or `valueFrom` in the app's own `app.yaml`. Deploy
 * and `bundle run` pass, and the app starts without the variable (Databricks CLI v1.34.0, 2027-01-01).
 *
 * Only when the bundle lists the app's resources: with none listed, they can have been added in the
 * workspace.
 */
import path from "node:path";
import { parse } from "yaml";
import type { InspectorIssue } from "./analysis/findings.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { issueLocation } from "./issueParts.js";
import type { SourceFile } from "./jobStructure.js";
import { suggestName } from "./nameSuggestion.js";
import { findWritten, writtenPaths } from "./settingVariables.js";
import { parseYamlLocations, type YamlLocation } from "./sourceLocations.js";
import { resolveExpressionForTarget } from "./targetResolution.js";

export interface AppResourceNameFinding {
  resourceId: string;
  /** The environment variable left out. */
  variable: string;
  name: string;
  field: "value_from" | "valueFrom";
  known: string[];
  suggestion?: string;
  setting: string;
  location?: YamlLocation;
}

/** The names Databricks reads the app's own settings from, in this order. */
const APP_FILES = ["app.yaml", "app.yml"];

type Block = Record<string, unknown>;
const isBlock = (value: unknown): value is Block => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * @param appFolder The local folder an app is deployed from, when it is known.
 * @param read A small file's text, or nothing when it isn't there.
 */
export function findAppResourceNames(
  config: ParsedBundleConfig, files: SourceFile[], target: string | undefined,
  appFolder: (key: string) => string | undefined, read: (file: string) => string | undefined,
): { findings: AppResourceNameFinding[]; lookedFor: string[] } {
  const findings: AppResourceNameFinding[] = [];
  const lookedFor: string[] = [];
  const filled = (text: string) => resolveExpressionForTarget(text, config, target).value;
  const apps = (config.resources as Block | undefined)?.apps;
  for (const [key, app] of Object.entries(isBlock(apps) ? apps : {})) {
    if (!isBlock(app) || !Array.isArray(app.resources) || app.resources.length === 0) continue;
    const known = app.resources.flatMap((item: unknown) => (isBlock(item) && typeof item.name === "string" ? [filled(item.name)] : []));
    // A name that isn't known could be any name.
    if (known.length < app.resources.length || known.some((name) => name.includes("${"))) continue;
    const check = (env: unknown, field: AppResourceNameFinding["field"], locate: (index: number, name: string) => YamlLocation | undefined) => {
      for (const [index, item] of (Array.isArray(env) ? env : []).entries()) {
        const written: unknown = isBlock(item) ? item[field] : undefined;
        if (typeof written !== "string" || written === "") continue;
        const name = field === "value_from" ? filled(written) : written;
        if (name.includes("${") || known.some((other) => other.toLowerCase() === name.toLowerCase())) continue;
        const suggestion = suggestName(name, known);
        const location = locate(index, name);
        findings.push({
          resourceId: `resources.apps.${key}`, variable: String((item as Block).name ?? ""), name, field, known,
          ...(suggestion ? { suggestion } : {}), setting: `config.env[${index}].${field}`, ...(location ? { location } : {}),
        });
      }
    };
    // Which of the two counts when both are there wasn't tested, so then only the bundle's is read.
    if (isBlock(app.config)) {
      check(app.config.env, "value_from", (index, name) =>
        findWritten(files, writtenPaths(["resources", "apps", key, "config", "env", index, "value_from"], target), (text) => filled(text) === name)?.location);
      continue;
    }
    const folder = appFolder(key);
    if (folder === undefined) continue;
    const candidates = APP_FILES.map((file) => path.join(folder, file));
    lookedFor.push(...candidates);
    for (const file of candidates) {
      const text = read(file);
      if (text === undefined) continue;
      let doc: unknown;
      try { doc = parse(text); } catch { break; }
      const locations = parseYamlLocations(file, text);
      check(isBlock(doc) ? doc.env : undefined, "valueFrom", (index) => locations.get(`env[${index}].valueFrom`));
      break;
    }
  }
  return { findings, lookedFor };
}

export function appResourceNameIssues(findings: readonly AppResourceNameFinding[]): InspectorIssue[] {
  return findings.map(({ resourceId, variable, name, field, known, suggestion, setting, location }) => ({
    id: `unknown-app-resource:${resourceId}:${field}:${setting}`,
    severity: "warning",
    kind: "unknown_app_resource",
    title: `App resource "${name}" may not exist, so ${variable || "this variable"} may not be set.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
    fixHint: `Use the name of one of the app's resources: ${known.slice(0, 5).map((other) => `"${other}"`).join(", ")}${known.length > 5 ? " and more" : ""}. Deploy passes, and the app starts without the variable.`,
    resourceId,
    yamlPath: `${resourceId}.${setting}`,
    ...issueLocation(location?.file, location?.line, location?.column),
  }));
}
