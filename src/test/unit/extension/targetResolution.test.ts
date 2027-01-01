import { describe, expect, test } from "@jest/globals";
import {
  defaultUnusedByTargets,
  isVariableResolvedForTarget,
  resolveExpressionForPreview,
  resolveExpressionForTarget,
  resolveVariableForTarget,
  unresolvedVariableForTarget,
  splitVariableReference,
} from "../../../bundle/targetResolution.js";
import { signedOutConfig } from "../../signedOutCli.js";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";

function bundle(): ParsedBundleConfig {
  return {
    bundle: { name: "demo" },
    variables: {
      warehouse_id: { default: "default-warehouse" },
      no_default: { description: "must be provided per target" },
      resolved_by_cli: { value: "cli-value" },
      lookup_only: { lookup: { warehouse: "main" } },
    },
    targets: {
      dev: {
        variables: {
          warehouse_id: "dev-warehouse",
          no_default: "dev-only",
        },
      },
      prod: {
        variables: {
          warehouse_id: "prod-warehouse",
        },
      },
    },
  };
}

describe("target resolution", () => {
  test("target overrides win over global defaults", () => {
    expect(resolveVariableForTarget(bundle(), "warehouse_id", "dev")).toMatchObject({
      value: "dev-warehouse",
      source: "target_override",
      status: "resolved",
    });
  });

  test("global defaults are used when a target has no override", () => {
    expect(
      resolveVariableForTarget(bundle(), "resolved_by_cli", "prod"),
    ).toMatchObject({
      value: "cli-value",
      source: "cli_resolved",
      status: "resolved",
    });
  });

  test("defined variables without a target value are unresolved for that target", () => {
    expect(isVariableResolvedForTarget(bundle(), "no_default", "prod")).toBe(
      false,
    );
  });

  test("structural preview preserves existing defined-variable behavior", () => {
    expect(isVariableResolvedForTarget(bundle(), "no_default", null)).toBe(true);
  });

  test("expressions resolve bundle target and variables for selected target", () => {
    expect(
      resolveExpressionForTarget(
        "${bundle.target}-${bundle.name}-${var.warehouse_id}",
        bundle(),
        "prod",
      ),
    ).toMatchObject({
      value: "prod-demo-prod-warehouse",
      changed: true,
      unresolvedVariables: [],
    });
  });

  test("unresolved variable expressions are preserved and reported", () => {
    expect(
      resolveExpressionForTarget("${var.missing}", bundle(), "dev"),
    ).toMatchObject({
      value: "${var.missing}",
      changed: false,
      unresolvedVariables: ["missing"],
    });
  });

  test("lookup-only variables are treated as lookup-backed, not missing definitions", () => {
    expect(resolveVariableForTarget(bundle(), "lookup_only", "prod")).toMatchObject({
      source: "lookup",
      status: "lookup",
    });
  });

  test("a target's own lookup is what it uses, also in place of a default", () => {
    const lookup = { lookup: { warehouse: "main" } };
    const withLookup: ParsedBundleConfig = {
      bundle: { name: "demo" },
      variables: { bare: { description: "set by each target" }, filled: { default: "abc" }, broken: { default: "${var.gone}" }, found: lookup },
      targets: { dev: { variables: { bare: lookup, filled: lookup, broken: lookup, found: "own" } }, prod: {} },
    };
    const inTarget = (name: string, target: string) => resolveVariableForTarget(withLookup, name, target);
    for (const name of ["bare", "filled", "broken"]) expect(inTarget(name, "dev")).toMatchObject({ source: "lookup", status: "lookup", value: undefined });
    expect(inTarget("found", "dev")).toMatchObject({ source: "target_override", value: "own" });
    expect(inTarget("bare", "prod").status).toBe("unresolved");
    expect(inTarget("filled", "prod")).toMatchObject({ source: "global_default", value: "abc" });
    expect(inTarget("broken", "prod").status).toBe("unresolved");
  });
});

// Values the CLI gives for the same references, with a workspace to resolve
// against (CLI 1.21.0; acceptance tests variables/complex and
// resolve-field-within-complex; "reference does not exist" for a missing field).
describe("fields and items of complex variables", () => {
  const complexBundle = (): ParsedBundleConfig =>
    ({
      bundle: { name: "demo" },
      variables: {
        c: { type: "complex", default: { a: { b: "c_a_b" }, list: [{ x: "x0" }, { x: "x1" }] } },
        l: { type: "complex", default: ["l0", "l1"] },
        req: { description: "set by each target" },
        lk: { lookup: { cluster: "shared" } },
      },
      targets: {
        short: { variables: { c: { a: { b: "short_b" }, list: [] }, req: "set" } },
        full: { variables: { c: { default: { a: { b: "full_b" } } } } },
      },
    }) as unknown as ParsedBundleConfig;

  test("splits a reference into the variable and the path into its value", () => {
    expect(splitVariableReference("s")).toEqual({ name: "s", path: [] });
    expect(splitVariableReference("c.a.b")).toEqual({ name: "c", path: ["a", "b"] });
    expect(splitVariableReference("c.list[1].x")).toEqual({ name: "c", path: ["list", 1, "x"] });
    expect(splitVariableReference("l[0]")).toEqual({ name: "l", path: [0] });
    expect(splitVariableReference("my-var")).toEqual({ name: "my-var", path: [] });
  });

  test("reads a field, a list item and an item's field from the default", () => {
    expect(resolveVariableForTarget(complexBundle(), "c.a.b", null)).toMatchObject({ value: "c_a_b", source: "global_default", status: "resolved" });
    expect(resolveVariableForTarget(complexBundle(), "c.list[1].x", null)).toMatchObject({ value: "x1", status: "resolved" });
    expect(resolveVariableForTarget(complexBundle(), "l[0]", null)).toMatchObject({ value: "l0", status: "resolved" });
    expect(isVariableResolvedForTarget(complexBundle(), "c.list[1].x", null)).toBe(true);
  });

  test("reads fields from a target's shorthand and full-form overrides", () => {
    expect(resolveVariableForTarget(complexBundle(), "c.a.b", "short")).toMatchObject({ value: "short_b", source: "target_override" });
    expect(resolveVariableForTarget(complexBundle(), "c.a.b", "full")).toMatchObject({ value: "full_b", source: "target_override" });
  });

  test("a field or item the value doesn't have is unresolved, as the CLI reports it", () => {
    expect(resolveVariableForTarget(complexBundle(), "c.nope", null).status).toBe("unresolved");
    expect(resolveVariableForTarget(complexBundle(), "l[5]", null).status).toBe("unresolved");
    expect(resolveVariableForTarget(complexBundle(), "c.list[0].x", "short").status).toBe("unresolved");
    expect(isVariableResolvedForTarget(complexBundle(), "c.nope", null)).toBe(false);
  });

  test("reads a target's mapping as the full form only when every key is a variable setting", () => {
    // CLI 1.21.0: {a: x} and {default: x, a: y} are values; {default: x} and {description, default} are full forms.
    const b = {
      bundle: { name: "demo" },
      variables: { c: { type: "complex", default: { a: "base" } }, s: { default: "base" } },
      targets: {
        shorthand: { variables: { c: { a: "shorthand_map" } } },
        full: { variables: { c: { default: { a: "full_form" } }, s: { default: "string_full" } } },
        mixed: { variables: { c: { default: "has_default_key", a: "other" } } },
        described: { variables: { c: { description: "d", default: { a: "described" } } } },
      },
    } as unknown as ParsedBundleConfig;
    expect(resolveVariableForTarget(b, "c.a", "shorthand").value).toBe("shorthand_map");
    expect(resolveVariableForTarget(b, "c.a", "full").value).toBe("full_form");
    expect(resolveVariableForTarget(b, "s", "full").value).toBe("string_full");
    expect(resolveVariableForTarget(b, "c.a", "mixed").value).toBe("other");
    expect(resolveVariableForTarget(b, "c.default", "mixed").value).toBe("has_default_key");
    expect(resolveVariableForTarget(b, "c.a", "described").value).toBe("described");
  });

  test("a field of a lookup is not judged: its value is only known with a login", () => {
    expect(resolveVariableForTarget(complexBundle(), "lk.anything", null).status).toBe("lookup");
  });

  test("no default is unset in the preview and unresolved in a target that doesn't set it", () => {
    expect(resolveVariableForTarget(complexBundle(), "req", null)).toMatchObject({ source: "no_default", status: "unset" });
    expect(isVariableResolvedForTarget(complexBundle(), "req", null)).toBe(true);
    expect(resolveVariableForTarget(complexBundle(), "req", "full").status).toBe("unresolved");
    expect(resolveVariableForTarget(complexBundle(), "req", "short")).toMatchObject({ value: "set", source: "target_override" });
  });

  test("expressions fill in fields", () => {
    expect(resolveExpressionForTarget("pre-${var.c.a.b}-${var.l[1]}", complexBundle(), null).value).toBe("pre-c_a_b-l1");
  });
});

// In a target the CLI's output has `default` (from the bundle files, the target's
// override merged in) and `value` (what deploys). A BUNDLE_VAR_ environment variable
// or variable-overrides.json changes only `value` (CLI 1.21.0).
describe("values set outside the bundle files", () => {
  const fromTarget = (value: string, merged: string, override?: string): ParsedBundleConfig =>
    ({
      bundle: { name: "demo" },
      variables: { s: { default: merged, value } },
      targets: { t: { variables: override === undefined ? {} : { s: override } } },
    }) as unknown as ParsedBundleConfig;

  test("an override the CLI used is the target's", () => {
    expect(resolveVariableForTarget(fromTarget("s_short", "s_short", "s_short"), "s", "t")).toMatchObject({ value: "s_short", source: "target_override" });
  });

  test("an environment variable or overrides file that beats the target's override shows the CLI's value", () => {
    expect(resolveVariableForTarget(fromTarget("s_from_env", "s_short", "s_short"), "s", "t")).toMatchObject({ value: "s_from_env", source: "outside_files" });
  });

  test("one that beats the default with no override shows the CLI's value", () => {
    expect(resolveVariableForTarget(fromTarget("s_from_env", "s_default"), "s", "t")).toMatchObject({ value: "s_from_env", source: "outside_files" });
  });

  test("a default the CLI used stays resolved, and complex values compare whatever the key order", () => {
    expect(resolveVariableForTarget(fromTarget("s_default", "s_default"), "s", "t").source).toBe("cli_resolved");
    const complex = {
      bundle: { name: "demo" },
      variables: { c: { default: { a: 1, b: 2 }, value: { b: 2, a: 1 } } },
      targets: { t: { variables: { c: { a: 1, b: 2 } } } },
    } as unknown as ParsedBundleConfig;
    expect(resolveVariableForTarget(complex, "c.b", "t")).toMatchObject({ value: "2", source: "target_override" });
  });
});

describe("escaped references and chained variables (#609)", () => {
  test("preserves escaped $${...} verbatim while resolving unescaped ${...}", () => {
    const b: ParsedBundleConfig = {
      bundle: { name: "demo" },
      variables: { x: { default: "dev" } },
      targets: { prod: { variables: { x: "prod" } } },
    };

    expect(resolveExpressionForTarget("$${var.x}-${var.x}", b, "prod")).toEqual({
      value: "$${var.x}-prod",
      changed: true,
      unresolvedVariables: [],
    });
    expect(resolveExpressionForTarget("$${var.x}-$${bundle.name}-$${bundle.target}", b, "prod")).toEqual({
      value: "$${var.x}-$${bundle.name}-$${bundle.target}",
      changed: false,
      unresolvedVariables: [],
    });
    expect(resolveExpressionForTarget("$${var.missing}", b, "prod")).toEqual({
      value: "$${var.missing}",
      changed: false,
      unresolvedVariables: [],
    });
  });

  test("resolves chained variables across defaults, bundle metadata, and target overrides", () => {
    const b: ParsedBundleConfig = {
      bundle: { name: "shop" },
      variables: {
        env: { default: "dev" },
        prefix: { default: "${bundle.name}-${var.env}" },
        catalog: { default: "${var.prefix}_catalog" },
        target_tagged: { default: "${bundle.target}-${var.env}" },
        diamond: { default: "${var.prefix}:${var.catalog}" },
      },
      targets: {
        prod: { variables: { env: "prod" } },
      },
    };

    expect(resolveVariableForTarget(b, "catalog", null)).toMatchObject({
      value: "shop-dev_catalog",
      source: "global_default",
      status: "resolved",
    });
    expect(resolveVariableForTarget(b, "catalog", "prod")).toMatchObject({
      value: "shop-prod_catalog",
      source: "global_default",
      status: "resolved",
    });
    expect(resolveVariableForTarget(b, "diamond", "prod")).toMatchObject({
      value: "shop-prod:shop-prod_catalog",
      status: "resolved",
    });
    // Structural preview leaves ${bundle.target} unexpanded without failing as unresolved.
    expect(resolveVariableForTarget(b, "target_tagged", null)).toMatchObject({
      value: "${bundle.target}-dev",
      status: "resolved",
    });
    expect(resolveVariableForTarget(b, "target_tagged", "prod")).toMatchObject({
      value: "prod-prod",
      status: "resolved",
    });
  });

  test("resolves references between distinct fields of a complex variable without false cycle detection", () => {
    const b: ParsedBundleConfig = {
      bundle: { name: "demo" },
      variables: {
        a: { type: "complex", default: { x: "main", y: "${var.b}" } },
        b: { default: "${var.a.x}" },
      },
    };

    expect(resolveVariableForTarget(b, "a.y", null)).toMatchObject({
      value: "main",
      status: "resolved",
    });
  });

  test("detects direct and indirect variable cycles cleanly without infinite recursion", () => {
    const b: ParsedBundleConfig = {
      bundle: { name: "demo" },
      variables: {
        self: { default: "${var.self}" },
        a: { default: "pre-${var.b}" },
        b: { default: "${var.a}-post" },
        target_loop: { default: "ok" },
      },
      targets: {
        dev: { variables: { target_loop: "${var.b}" } },
      },
    };

    expect(resolveVariableForTarget(b, "self", null)).toMatchObject({ status: "unresolved", source: "unresolved", value: undefined });
    expect(resolveVariableForTarget(b, "a", null)).toMatchObject({ status: "unresolved", source: "unresolved", value: undefined });
    expect(resolveExpressionForTarget("${var.a}", b, null)).toEqual({
      value: "${var.a}",
      changed: false,
      unresolvedVariables: ["a"],
    });
    expect(resolveVariableForTarget(b, "target_loop", null)).toMatchObject({ value: "ok", status: "resolved" });
    expect(resolveVariableForTarget(b, "target_loop", "dev").status).toBe("unresolved");
  });

  test("conservatively propagates unset and lookup states in structural preview without false unresolved errors", () => {
    const b: ParsedBundleConfig = {
      bundle: { name: "demo" },
      variables: {
        req: { description: "set by each target" },
        lk: { lookup: { warehouse: "shared" } },
        derived_req: { default: "prefix-${var.req}" },
        derived_lk: { default: "wh-${var.lk}" },
        derived_missing: { default: "x-${var.missing}" },
        mixed_req_missing: { default: "${var.req}-${var.missing}" },
        mixed_lk_missing: { default: "${var.lk}-${var.missing}" },
      },
      targets: {
        dev: { variables: { req: "dev_val" } },
        prod: {},
      },
    };

    // Structural preview: unset and lookup stay conservative (not unresolved).
    expect(resolveVariableForTarget(b, "derived_req", null)).toMatchObject({ status: "unset", source: "no_default", value: undefined });
    expect(isVariableResolvedForTarget(b, "derived_req", null)).toBe(true);
    expect(resolveVariableForTarget(b, "derived_lk", null)).toMatchObject({ status: "lookup", source: "lookup", value: undefined });
    expect(isVariableResolvedForTarget(b, "derived_lk", null)).toBe(true);

    // Target with req set resolves derived_req; target without req marks it unresolved.
    expect(resolveVariableForTarget(b, "derived_req", "dev")).toMatchObject({ value: "prefix-dev_val", status: "resolved" });
    expect(resolveVariableForTarget(b, "derived_req", "prod").status).toBe("unresolved");
    expect(isVariableResolvedForTarget(b, "derived_req", "prod")).toBe(false);

    // Genuine missing reference always surfaces as unresolved even if combined with unset or lookup.
    expect(resolveVariableForTarget(b, "derived_missing", null).status).toBe("unresolved");
    expect(resolveVariableForTarget(b, "mixed_req_missing", null).status).toBe("unresolved");
    expect(resolveVariableForTarget(b, "mixed_lk_missing", null).status).toBe("unresolved");
    expect(isVariableResolvedForTarget(b, "derived_missing", null)).toBe(false);
  });
});

describe("a reference inside a variable's name (#1378)", () => {
  // `bundle validate -t` on CLI v1.34.0, 2026-12-30: the inner one is filled in first.
  const b: ParsedBundleConfig = {
    bundle: { name: "demo" },
    variables: {
      catalog_dev: { default: "dev_cat" },
      region: { default: "none" },
      bucket_eu: { default: "s3-eu" },
      settings: { default: { dev: { catalog: "field_cat" } } },
    },
    targets: { dev: { variables: { region: "eu" } }, prod: {} },
  };

  test.each([
    ["${var.catalog_${bundle.target}}", "dev_cat"],
    ["${var.settings.${bundle.target}.catalog}", "field_cat"],
    ["a-${var.bucket_${var.region}}-b-${var.region}", "a-s3-eu-b-eu"],
    ["$${var.catalog_x}-${var.catalog_${bundle.target}}", "$${var.catalog_x}-dev_cat"],
  ])("%s is filled in for a target", (text, expected) => {
    expect(resolveExpressionForTarget(text, b, "dev")).toEqual({ value: expected, changed: true, unresolvedVariables: [] });
  });

  test.each(["catalog_${bundle.target}", "settings.${bundle.target}.catalog", "bucket_${var.region}"])("near miss (unresolved_variable): with no target, %s isn't known to be missing", (name) => {
    expect(resolveVariableForTarget(b, name, undefined)).toMatchObject({ name, status: "unset" });
    expect(isVariableResolvedForTarget(b, name)).toBe(true);
    expect(resolveExpressionForPreview(`\${var.${name}}`, b)).toBe(`\${var.${name}}`);
  });

  test("its default is unused when every target comes to another name, or replaces the variable it comes to", () => {
    const targets = (dev: Record<string, string>, prod: Record<string, string>): ParsedBundleConfig =>
      ({ ...b, targets: { dev: { variables: dev }, prod: { variables: prod } } });
    const unused = (bundle: ParsedBundleConfig) => defaultUnusedByTargets(bundle, "bucket_${var.region}");
    expect(unused(targets({ region: "eu" }, { region: "us" }))).toBe(true);
    expect(unused(targets({ region: "eu" }, { bucket_none: "x" }))).toBe(true);
    // One target keeps the default, or writes the same value.
    expect(unused(targets({ region: "eu" }, {}))).toBe(false);
    expect(unused(targets({ region: "eu" }, { region: "none" }))).toBe(false);
    expect(unused({ ...b, targets: {} })).toBe(false);
  });

  test("one that is missing in the target is still found, by the name it comes to", () => {
    expect(resolveVariableForTarget(b, "catalog_${bundle.target}", "prod")).toMatchObject({
      name: "catalog_${bundle.target}", status: "unresolved", cause: { kind: "missing", variable: "catalog_prod" },
    });
  });
});

describe("resolveExpressionForPreview: no target shows only values some target deploys", () => {
  const bundle = (extra: Partial<ParsedBundleConfig>): ParsedBundleConfig => ({ bundle: { name: "b" }, ...extra });
  const everyTargetReplaces = bundle({
    variables: { max_cu: { default: "1" } },
    targets: { dev: { variables: { max_cu: "2" } }, prod: { variables: { max_cu: "8" } } },
  });

  test("a default every target replaces stays as written; a picked target gives its value", () => {
    expect(resolveExpressionForPreview("up to ${var.max_cu}", everyTargetReplaces)).toBe("up to ${var.max_cu}");
    expect(resolveExpressionForPreview("up to ${var.max_cu}", everyTargetReplaces, "prod")).toBe("up to 8");
  });

  test("control: shown when one target keeps the default, or one sets the same value", () => {
    const oneKeeps = bundle({ variables: { max_cu: { default: "1" } }, targets: { dev: {}, prod: { variables: { max_cu: "8" } } } });
    expect(resolveExpressionForPreview("${var.max_cu}", oneKeeps)).toBe("1");
    const sameValue = bundle({ variables: { max_cu: { default: "1" } }, targets: { dev: { variables: { max_cu: "1" } } } });
    expect(resolveExpressionForPreview("${var.max_cu}", sameValue)).toBe("1");
    expect(resolveExpressionForPreview("${var.max_cu}", bundle({ variables: { max_cu: { default: "1" } } }))).toBe("1");
  });

  test("a chain whose end every target replaces stays as written", () => {
    const chain = bundle({
      variables: { b: { default: "1" }, a: { default: "${var.b}" } },
      targets: { dev: { variables: { b: "2" } }, prod: { variables: { b: "8" } } },
    });
    expect(resolveExpressionForPreview("${var.a}", chain)).toBe("${var.a}");
  });

  test("each reference is judged on its own; $${...} and bundle.name as before", () => {
    const mixed = bundle({
      variables: { max_cu: { default: "1" }, region: { default: "eu" } },
      targets: { dev: { variables: { max_cu: "2" } } },
    });
    expect(resolveExpressionForPreview("${var.region}/${var.max_cu}", mixed)).toBe("eu/${var.max_cu}");
    expect(resolveExpressionForPreview("$${var.region}", mixed)).toBe("$${var.region}");
    expect(resolveExpressionForPreview("${bundle.name}-${var.region}", mixed)).toBe("b-eu");
  });
});

// Validated and deployed on CLI 0.299.0 and 1.34.0, 2027-01-01 (#1501).
describe("a field of a variable that is another variable", () => {
  const b = signedOutConfig([JSON.stringify({
    variables: {
      small: { default: { node: "m5d.large", tags: "${var.team}" } },
      team: { default: { name: "data" } },
      broken: { default: { owner: "${var.gone}" } },
      uses_broken: { default: "${var.broken}" },
      cluster: { default: "${var.small}" },
      again: { default: "${var.cluster}" },
      items: { default: [{ x: "one" }, { x: "two" }] },
      list: { default: "${var.items}" },
      picked: { description: "each target picks one" },
      found: { lookup: { cluster: "shared" } },
      through_lookup: { default: "${var.found}" },
      in_variable: { default: "${var.cluster.node}" },
      way: { default: "${var.cluster.node}" },
      loop_a: { default: "${var.loop_b}" },
      loop_b: { default: "${var.loop_a}" },
      text: { default: "a-${var.small}" },
    },
    targets: { dev: { variables: { picked: "${var.small}" } } },
  })]);

  test.each([
    ["cluster.node", "m5d.large"],
    ["again.node", "m5d.large"],
    ["again.tags.name", "data"],
    ["list[1].x", "two"],
  ])("%s in a resource is %s", (name, value) => {
    expect(resolveVariableForTarget(b, name, null)).toMatchObject({ name, value, status: "resolved", source: "global_default" });
  });

  test("a target can pick the variable, and a lookup is still a lookup", () => {
    expect(resolveVariableForTarget(b, "picked.node", "dev")).toMatchObject({ value: "m5d.large", source: "target_override" });
    expect(resolveVariableForTarget(b, "through_lookup.node", null).status).toBe("lookup");
  });

  test("what the CLI refuses stays unresolved, and names the variable at fault", () => {
    const cause = (name: string, inResource?: boolean) => unresolvedVariableForTarget(b, name, null, inResource)?.cause;
    expect(cause("cluster.nope")).toEqual({ kind: "missing", variable: "cluster.nope" });
    expect(cause("uses_broken.owner")).toEqual({ kind: "missing", variable: "gone" });
    expect(cause("text.node")).toEqual({ kind: "missing", variable: "text.node" });
    expect(cause("loop_a.x")).toEqual({ kind: "loop" });
    // Read by a variable, by one on the way to the field, or by a setting outside resources.
    expect(cause("in_variable")).toEqual({ kind: "missing", variable: "cluster.node" });
    expect(cause("way.x")).toEqual({ kind: "missing", variable: "cluster.node" });
    expect(cause("cluster.node", false)).toEqual({ kind: "missing", variable: "cluster.node" });
    expect(cause("small.node", false)).toBeUndefined();
  });
});
