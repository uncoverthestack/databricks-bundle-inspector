import type { ParsedBundleConfig, Variable } from "./graph/bundleGraph.js";
import { hasOwnKey, own } from "./ownKeys.js";
import { ONE_VARIABLE, VARIABLE_NAME } from "./variablePattern.js";

export type ResolutionSource =
  | "cli_resolved"
  | "target_override"
  | "global_default"
  | "lookup"
  | "no_default"
  | "outside_files"
  | "unresolved";

export interface VariableResolution {
  name: string;
  expression: string;
  value: string | undefined;
  source: ResolutionSource;
  /**
   * `unset`: the structural preview of a variable with no default. A target, an
   * environment variable or variable-overrides.json may set it, so it is not an error.
   */
  status: "resolved" | "lookup" | "unset" | "unresolved";
  /**
   * Why an `unresolved` value is: variables that refer back to each other, or the variable
   * that has no value, which may be one further down a chain (`a` defaults to `${var.b}`).
   */
  cause?: UnresolvedCause;
}

export type UnresolvedCause = { kind: "loop" } | { kind: "missing"; variable: string };

export interface ExpressionResolution {
  value: string;
  changed: boolean;
  unresolvedVariables: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringifyValue(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null
  ) {
    return String(value);
  }
  return JSON.stringify(value);
}

function rawValue(
  definition: Variable | Record<string, unknown> | unknown,
  key: "value" | "default",
): { found: boolean; value?: unknown } {
  if (!isRecord(definition) || !hasOwnKey(definition, key)) return { found: false };
  return { found: true, value: definition[key] };
}

/** The settings a variable can have, which make a target's override its full form. */
export const VARIABLE_SETTINGS = new Set(["default", "description", "lookup", "type", "value"]);

/**
 * Whether a target's override is the full form (`default:`, `lookup:` ...) rather than
 * the value itself. The CLI reads a mapping as the full form only when every key is
 * a variable setting: `{default: x, a: y}` is a complex value (checked on CLI 1.21.0).
 */
export function isFullFormOverride(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length > 0 && Object.keys(value).every((key) => VARIABLE_SETTINGS.has(key));
}

function targetOverrideRaw(value: unknown): { found: boolean; value?: unknown } {
  if (isFullFormOverride(value)) {
    const own = rawValue(value, "value");
    return own.found ? own : rawValue(value, "default");
  }
  return { found: true, value };
}

/**
 * A reference as the variable it names and the path into that variable's value:
 * `c.list[1].x` is the variable `c` and the path `list`, 1, `x`. The CLI reads
 * fields and list items of a complex variable this way (acceptance tests
 * variables/complex and resolve-field-within-complex).
 */
export function splitVariableReference(reference: string): { name: string; path: (string | number)[] } {
  const [name = reference, ...rest] = reference.split(/\.|\[|\]/).filter((part) => part !== "");
  return { name, path: rest.map((part) => (/^\d+$/.test(part) ? Number(part) : part)) };
}

/** JSON with sorted keys, to compare values from YAML and from the CLI's JSON. */
function sameValue(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : isRecord(value)
        ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
        : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** The value at a path, or `found: false` when the path is not in it. */
export function valueAtPath(value: unknown, path: (string | number)[]): { found: boolean; value?: unknown } {
  let current = value;
  for (const key of path) {
    if (Array.isArray(current) && typeof key === "number" && key < current.length) {
      current = current[key];
    } else if (isRecord(current) && typeof key === "string" && hasOwnKey(current, key)) {
      current = current[key];
    } else {
      return { found: false };
    }
  }
  return { found: true, value: current };
}

/**
 * The reference that leads on when a path runs into a variable: with `cluster: ${var.small}`,
 * the path `node_type_id` in `cluster` is `small.node_type_id`. `through` is the variable it runs into.
 */
export function referenceThroughVariable(value: unknown, path: (string | number)[]): { through: string; reference: string } | undefined {
  for (let read = 0; read < path.length; read++) {
    const at = valueAtPath(value, path.slice(0, read));
    if (!at.found) return undefined;
    const through = typeof at.value === "string" ? ONE_VARIABLE.exec(at.value)?.[0].slice(6, -1) : undefined;
    if (through === undefined) continue;
    const rest = path.slice(read).map((part) => (typeof part === "number" ? `[${part}]` : `.${part}`)).join("");
    return { through, reference: through + rest };
  }
  return undefined;
}

/**
 * What the files set a variable to for one target, before references in it are filled in: the
 * target's own value or `lookup`, else the variable's. Nothing when neither sets one.
 */
export function writtenVariable(
  bundle: ParsedBundleConfig,
  name: string,
  target: string | undefined,
): { value?: unknown; lookup?: Record<string, unknown> } | undefined {
  const read = (definition: Record<string, unknown>) => {
    const lookup = definition.lookup;
    if (isRecord(lookup)) return { lookup };
    const value = definition.value ?? definition.default;
    return value === undefined || value === null ? undefined : { value };
  };
  const variables = target === undefined ? undefined : own(bundle.targets, target)?.variables;
  if (variables && hasOwnKey(variables, name)) {
    const override = variables[name];
    const written = isFullFormOverride(override) ? read(override) : override === null ? undefined : { value: override };
    if (written) return written;
  }
  const definition = own(bundle.variables, name);
  return isRecord(definition) ? read(definition) : undefined;
}

/**
 * @param inResource Whether a resource's setting uses the variable. The CLI fills in variables
 * first and resources after that, so only a resource can read a field of a variable that is itself
 * another variable. In a variable or any other setting the CLI stops: "expected a map to index"
 * (live on CLI 0.299.0 and 1.34.0).
 */
export function resolveVariableForTarget(
  parsedBundle: ParsedBundleConfig | null | undefined,
  variableName: string,
  targetName?: string | null,
  visited: ReadonlySet<string> = new Set(),
  inResource = visited.size === 0,
): VariableResolution {
  const expression = `\${var.${variableName}}`;
  if (variableName.includes("${")) {
    // `catalog_${bundle.target}`: the name itself is filled in first. With no target it may not be
    // known, or be another one than any target uses, so a missing variable is only sure with one.
    const filled = resolveExpressionForTarget(variableName, parsedBundle, targetName, visited).value;
    const outer = filled.includes("${") ? undefined : resolveVariableForTarget(parsedBundle, filled, targetName, visited, inResource);
    if (!outer || (!targetName && outer.status === "unresolved")) {
      return { name: variableName, expression, value: undefined, source: "no_default", status: "unset" };
    }
    return { ...outer, name: variableName, expression };
  }
  const { name, path } = splitVariableReference(variableName);
  const visitKey = path.length === 0 ? name : `${name}\u0000${path.map(String).join("\u0000")}`;
  if (visited.has(visitKey) || visited.has(variableName)) {
    return { name: variableName, expression, value: undefined, source: "unresolved", status: "unresolved", cause: { kind: "loop" } };
  }
  const missing: UnresolvedCause = { kind: "missing", variable: variableName };
  const variableDefinition = own(parsedBundle?.variables, name);
  const result = (
    source: ResolutionSource,
    raw: { found: boolean; value?: unknown },
  ): VariableResolution => {
    // A field or item the value doesn't have: the CLI says "reference does not exist".
    const field = valueAtPath(raw.value, path);
    const nextVisited = new Set(visited).add(visitKey);
    if (!field.found) {
      const unresolved = (cause: UnresolvedCause = missing): VariableResolution =>
        ({ name: variableName, expression, value: undefined, source: "unresolved", status: "unresolved", cause });
      const onward = inResource ? referenceThroughVariable(raw.value, path) : undefined;
      if (!onward) return unresolved();
      // The variable it runs into is used in a variable, so it has to have a value there first.
      const through = resolveVariableForTarget(parsedBundle, onward.through, targetName, nextVisited);
      if (through.status === "unresolved") return unresolved(through.cause);
      const end = resolveVariableForTarget(parsedBundle, onward.reference, targetName, nextVisited, true);
      if (end.status === "unresolved") {
        const noSuchField = end.cause?.kind === "missing" && end.cause.variable === onward.reference;
        return unresolved(noSuchField ? missing : end.cause);
      }
      return { ...end, name: variableName, expression, source: end.status === "resolved" ? source : end.source };
    }
    const rawStr = stringifyValue(field.value);
    if (rawStr === undefined) {
      return { name: variableName, expression, value: undefined, source, status: "resolved" };
    }
    const inner = resolveExpressionWithDetails(rawStr, parsedBundle, targetName, nextVisited);
    if (inner.hasUnresolved) {
      return {
        name: variableName,
        expression,
        value: undefined,
        source: "unresolved",
        status: "unresolved",
        cause: inner.unresolvedCause ?? missing,
      };
    }
    if (inner.hasLookup) {
      return { name: variableName, expression, value: undefined, source: "lookup", status: "lookup" };
    }
    if (inner.hasUnset) {
      return { name: variableName, expression, value: undefined, source: "no_default", status: "unset" };
    }
    return { name: variableName, expression, value: inner.value, source, status: "resolved" };
  };

  const cliResolved = rawValue(variableDefinition, "value");
  if (targetName) {
    const targetVariables = own(parsedBundle?.targets, targetName)?.variables;
    const override =
      targetVariables && hasOwnKey(targetVariables, name) ? targetOverrideRaw(targetVariables[name]) : { found: false };
    // The CLI's value is what deploys. A BUNDLE_VAR_ environment variable or
    // variable-overrides.json wins over the target's override (docs, precedence order).
    if (override.found && (!cliResolved.found || sameValue(override.value, cliResolved.value))) {
      return result("target_override", override);
    }
    const globalDefault = rawValue(variableDefinition, "default");
    if (
      cliResolved.found &&
      (override.found || (globalDefault.found && !sameValue(globalDefault.value, cliResolved.value)))
    ) {
      return result("outside_files", cliResolved);
    }
  }

  if (cliResolved.found) return result("cli_resolved", cliResolved);

  // The target's own `lookup` comes before the variable's default. The CLI finds its value with a sign-in only.
  const isLookup = parsedBundle && writtenVariable(parsedBundle, name, targetName ?? undefined)?.lookup !== undefined;
  const globalDefault = rawValue(variableDefinition, "default");
  if (globalDefault.found && !isLookup) return result("global_default", globalDefault);

  if (isLookup) {
    return {
      name: variableName,
      expression,
      value: undefined,
      source: "lookup",
      status: "lookup",
    };
  }

  // Defined with no default: in a target nothing set it, which the CLI rejects; the
  // preview can't know, as a target or the environment may set it.
  if (variableDefinition !== undefined && !targetName) {
    return { name: variableName, expression, value: undefined, source: "no_default", status: "unset" };
  }

  return {
    name: variableName,
    expression,
    value: undefined,
    source: "unresolved",
    status: "unresolved",
    cause: missing,
  };
}

interface ExpressionResolutionDetails extends ExpressionResolution {
  hasUnresolved: boolean;
  hasLookup: boolean;
  hasUnset: boolean;
  /** A missing variable wins over a loop: the loop has its own finding. */
  unresolvedCause?: UnresolvedCause;
}

function resolveExpressionWithDetails(
  value: string,
  parsedBundle: ParsedBundleConfig | null | undefined,
  targetName?: string | null,
  visited: ReadonlySet<string> = new Set(),
): ExpressionResolutionDetails {
  const unresolvedVariables = new Set<string>();
  let changed = false;
  let hasUnresolved = false;
  let hasLookup = false;
  let hasUnset = false;
  let unresolvedCause: UnresolvedCause | undefined;

  const resolved = value.replace(
    new RegExp(String.raw`\$\{(bundle\.name|bundle\.target|var\.(${VARIABLE_NAME}))\}`, "g"),
    (match, token, variableName, offset: number) => {
      // `$${...}` is an escaped literal in the CLI (v1.15.0+); preserve it verbatim.
      if (offset > 0 && value[offset - 1] === "$") {
        return match;
      }

      if (token === "bundle.name" && parsedBundle?.bundle?.name) {
        changed = true;
        return parsedBundle.bundle.name;
      }

      if (token === "bundle.target" && targetName) {
        changed = true;
        return targetName;
      }

      if (typeof variableName === "string") {
        const variable = resolveVariableForTarget(
          parsedBundle,
          variableName,
          targetName,
          visited,
        );
        if (variable.status === "resolved" && variable.value !== undefined) {
          changed = true;
          return variable.value;
        }
        if (variable.status === "unresolved") {
          hasUnresolved = true;
          if (variable.cause && (unresolvedCause === undefined || (unresolvedCause.kind === "loop" && variable.cause.kind === "missing"))) {
            unresolvedCause = variable.cause;
          }
        }
        else if (variable.status === "lookup") hasLookup = true;
        else if (variable.status === "unset") hasUnset = true;
        unresolvedVariables.add(variableName);
      }

      return match;
    },
  );

  return {
    value: resolved,
    changed,
    unresolvedVariables: [...unresolvedVariables],
    hasUnresolved,
    hasLookup,
    hasUnset,
    ...(unresolvedCause ? { unresolvedCause } : {}),
  };
}

export function resolveExpressionForTarget(
  value: string,
  parsedBundle: ParsedBundleConfig | null | undefined,
  targetName?: string | null,
  visited: ReadonlySet<string> = new Set(),
): ExpressionResolution {
  const { value: resolved, changed, unresolvedVariables } = resolveExpressionWithDetails(
    value,
    parsedBundle,
    targetName,
    visited,
  );
  return {
    value: resolved,
    changed,
    unresolvedVariables,
  };
}

/**
 * A value for display. With a target, that target's value. With none (the structural preview),
 * each `${var.*}` is filled in only when some target deploys that value: a default every target
 * replaces, directly or further down a chain, isn't deployed anywhere, so it stays as written.
 * `$${...}` stays as written: the CLI doesn't resolve it.
 */
export function resolveExpressionForPreview(
  value: string,
  parsedBundle: ParsedBundleConfig | null | undefined,
  targetName?: string | null,
): string {
  if (targetName) return resolveExpressionForTarget(value, parsedBundle, targetName).value;
  const targets = Object.keys(parsedBundle?.targets ?? {});
  return value.replace(new RegExp(String.raw`\$\{(?:bundle\.name|bundle\.target|var\.${VARIABLE_NAME})\}`, "g"), (match: string, offset: number) => {
    if (offset > 0 && value[offset - 1] === "$") return match;
    const preview = resolveExpressionForTarget(match, parsedBundle, null).value;
    if (preview === match || !match.startsWith("${var.") || targets.length === 0) return preview;
    return targets.some((target) => resolveExpressionForTarget(match, parsedBundle, target).value === preview) ? preview : match;
  });
}

/**
 * Whether every declared target replaces the root value of this variable. For a name that holds
 * another reference (`runtime_${var.tier}`), also whether every target comes to another name.
 */
export function defaultUnusedByTargets(bundle: ParsedBundleConfig | null | undefined, reference: string): boolean {
  const nameIn = (target: string | null) => (reference.includes("${") ? resolveExpressionForTarget(reference, bundle, target).value : reference);
  const byDefault = nameIn(null);
  const targets = Object.entries(bundle?.targets ?? {});
  return targets.length > 0 && targets.every(([target, settings]) => {
    const name = nameIn(target);
    return name !== byDefault || hasOwnKey(settings?.variables, splitVariableReference(name).name);
  });
}

export function isVariableResolvedForTarget(
  parsedBundle: ParsedBundleConfig | null | undefined,
  variableName: string,
  targetName?: string | null,
): boolean {
  return unresolvedVariableForTarget(parsedBundle, variableName, targetName) === undefined;
}

/**
 * The resolution that leaves this variable unresolved, with its cause; `undefined` when it
 * resolves. With no target and a default every target replaces, each target is asked.
 */
export function unresolvedVariableForTarget(
  parsedBundle: ParsedBundleConfig | null | undefined,
  variableName: string,
  targetName?: string | null,
  inResource = true,
): VariableResolution | undefined {
  const resolution = resolveVariableForTarget(parsedBundle, variableName, targetName, undefined, inResource);
  if (!targetName && resolution.status === "unresolved" && defaultUnusedByTargets(parsedBundle, variableName)) {
    for (const target of Object.keys(parsedBundle?.targets ?? {})) {
      const perTarget = resolveVariableForTarget(parsedBundle, variableName, target, undefined, inResource);
      if (perTarget.status === "unresolved") return perTarget;
    }
    return undefined;
  }
  return resolution.status === "unresolved" ? resolution : undefined;
}

/** Resolve only parameter containers, preserving strings inside those containers. */
export function resolveParameterContainers(bundle: ParsedBundleConfig): ParsedBundleConfig {
  const target = bundle.bundle?.target === "__bundle_inspector_probe__" ? undefined : bundle.bundle?.target;
  const container = (value: unknown): unknown => {
    if (typeof value !== "string" || !ONE_VARIABLE.test(value)) return value;
    const reference = value.slice(6, -1);
    if (!target && defaultUnusedByTargets(bundle, reference)) return value;
    const resolution = resolveVariableForTarget(bundle, reference, target);
    if (resolution.status !== "resolved") return value;
    const { name, path } = splitVariableReference(reference);
    const definition = own(bundle.variables, name);
    const raw = resolution.source === "target_override"
      ? targetOverrideRaw(own(own(bundle.targets, target ?? "")?.variables, name))
      : rawValue(definition, resolution.source === "global_default" ? "default" : "value");
    const field = valueAtPath(raw.value, path);
    return field.found && typeof field.value === "object" && field.value !== null ? field.value : value;
  };
  const task = (value: unknown): unknown => {
    if (!isRecord(value)) return value;
    const out = { ...value };
    for (const key of ["notebook_task", "sql_task", "spark_python_task", "python_wheel_task", "spark_jar_task", "dbt_task", "dbt_platform_task"]) {
      const payload = value[key];
      if (!isRecord(payload)) continue;
      out[key] = { ...payload,
        ...(payload.parameters !== undefined ? { parameters: container(payload.parameters) } : {}),
        ...(payload.base_parameters !== undefined ? { base_parameters: container(payload.base_parameters) } : {}),
      };
    }
    if (isRecord(value.for_each_task)) out.for_each_task = { ...value.for_each_task, task: task(value.for_each_task.task) };
    return out;
  };
  if (!bundle.resources?.jobs) return bundle;
  const jobs = Object.fromEntries(Object.entries(bundle.resources.jobs).map(([key, value]) => {
    if (!isRecord(value)) return [key, value];
    return [key, { ...value,
      ...(value.parameters !== undefined ? { parameters: container(value.parameters) } : {}),
      ...(Array.isArray(value.tasks) ? { tasks: value.tasks.map(task) } : {}),
    }];
  }));
  return { ...bundle, resources: { ...bundle.resources, jobs: jobs as NonNullable<typeof bundle.resources.jobs> } };
}
