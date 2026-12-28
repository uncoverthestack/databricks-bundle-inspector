import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { HELP, parseCliArgs } from "../../../cli/args.js";
import {
  cliErrorLine,
  findingFromIssue,
  findingsFromFailedValidate,
  pythonResourcesNotChecked,
  signInCommand,
  targetOnlyJobFindings,
  type CheckReport,
  type Finding,
} from "../../../cli/check.js";
import {
  escapeCommandData,
  escapeCommandProperty,
  exitCodeFor,
  failsOn,
  formatGithub,
  formatJson,
  formatMarkdown,
  formatReport,
  formatText,
  neutraliseCommands,
  orderFindings,
  summaryLine,
} from "../../../cli/formats.js";

/** A finding; an override set to undefined leaves that field out. */
const finding = (overrides: { [K in keyof Finding]?: Finding[K] | undefined } = {}): Finding => {
  const merged: Record<string, unknown> = {
    severity: "error",
    code: "missing_file",
    message: "File not found: ./src/a.py",
    file: "bundle/databricks.yml",
    line: 12,
    column: 5,
    docs: "https://example.test/docs/checks.md#missing_file",
    ...overrides,
  };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return merged as unknown as Finding;
};

const report = (findings: Finding[], extra: Partial<CheckReport> = {}): CheckReport => ({
  version: "1.2.3",
  databricksCli: { path: "/usr/local/bin/databricks", version: "v1.27.0" },
  bundles: [{ path: "bundle", name: "demo", validated: true, findings, ignored: [], notChecked: [] }],
  ...extra,
});

describe("arguments (#348)", () => {
  test("check with defaults: current folder, text, fail on errors, colour", () => {
    expect(parseCliArgs(["check"], {})).toEqual({
      command: "check",
      paths: ["."],
      format: "text",
      failOn: "error",
      output: undefined,
      color: true,
      showIgnored: false,
      databricksCli: undefined,
      target: undefined,
      profile: undefined,
    });
  });

  test("a real target and its profile", () => {
    expect(parseCliArgs(["check", "-t", "prod", "-p", "PROD"], {})).toMatchObject({ target: "prod", profile: "PROD" });
    expect(parseCliArgs(["check", "--target", "dev"], {})).toMatchObject({ target: "dev", profile: undefined });
  });

  test("every option", () => {
    expect(
      parseCliArgs(["check", "a", "b/databricks.yml", "--format", "github", "--fail-on", "warning", "--output", "r.md", "--databricks-cli", "/x/databricks", "--no-color", "--show-ignored"], {}),
    ).toEqual({
      command: "check",
      paths: ["a", "b/databricks.yml"],
      format: "github",
      failOn: "warning",
      output: "r.md",
      color: false,
      showIgnored: true,
      databricksCli: "/x/databricks",
      target: undefined,
      profile: undefined,
    });
  });

  test("changes, with its defaults and with every option (#104)", () => {
    expect(parseCliArgs(["changes"], {})).toEqual({ command: "changes", paths: ["."], format: "markdown", base: undefined, output: undefined, databricksCli: undefined });
    expect(parseCliArgs(["changes", "a", "b", "--format", "github", "--base", " release/1 ", "--output", "r.md", "--databricks-cli", "/x/databricks", "--no-color"], {})).toEqual({
      command: "changes",
      paths: ["a", "b"],
      format: "github",
      base: "release/1",
      output: "r.md",
      databricksCli: "/x/databricks",
    });
  });

  test("the help names every option", () => {
    for (const option of ["--format", "--fail-on", "--output", "--databricks-cli", "--target", "--profile", "--show-ignored", "--no-color", "--base", "--help", "--version"]) expect(HELP).toContain(option);
  });

  test("NO_COLOR turns colour off", () => {
    expect(parseCliArgs(["check"], { NO_COLOR: "1" })).toMatchObject({ color: false });
    expect(parseCliArgs(["check"], { NO_COLOR: "" })).toMatchObject({ color: true });
  });

  test("help and version", () => {
    expect(parseCliArgs(["--help"], {})).toEqual({ command: "help" });
    expect(parseCliArgs(["-h"], {})).toEqual({ command: "help" });
    expect(parseCliArgs(["help"], {})).toEqual({ command: "help" });
    expect(parseCliArgs(["--version"], {})).toEqual({ command: "version" });
    expect(parseCliArgs(["check", "-v"], {})).toEqual({ command: "version" });
  });

  test.each([
    [[], "Missing a command"],
    [["deploy"], 'Unknown command "deploy"'],
    [["check", "--format", "sarif"], "--format must be one of"],
    [["check", "--fail-on", "info"], "--fail-on must be one of"],
    [["check", "--sarif"], "Unknown option"],
    [["check", "--profile", "DEV"], "--profile is for --target"],
    [["check", "--target", ""], "--target needs a value"],
    [["check", "--output", " "], "--output needs a value"],
    [["check", "--format"], "argument missing"],
    [["check", "--base", "main"], "--base is not an option of check"],
    [["changes", "--fail-on", "error"], "--fail-on is not an option of changes"],
    [["changes", "--target", "prod"], "--target is not an option of changes"],
    [["changes", "--format", "json"], "--format of changes must be one of: markdown, github"],
    [["changes", "--base", ""], "--base needs a value"],
    [["changes", "--base=--output=x"], "--base must be a branch, a tag or a commit"],
  ])("wrong usage %j", (argv, message) => {
    const parsed = parseCliArgs(argv, {});
    expect(parsed.command).toBe("usage_error");
    expect((parsed as { message: string }).message).toContain(message);
  });
});

describe("failing and exit codes (#348)", () => {
  test("each --fail-on level", () => {
    expect(["error", "warning", "info"].map((s) => failsOn(s as Finding["severity"], "error"))).toEqual([true, false, false]);
    expect(["error", "warning", "info"].map((s) => failsOn(s as Finding["severity"], "warning"))).toEqual([true, true, false]);
    expect(["error", "warning", "info"].map((s) => failsOn(s as Finding["severity"], "note"))).toEqual([true, true, true]);
    expect(["error", "warning", "info"].map((s) => failsOn(s as Finding["severity"], "never"))).toEqual([false, false, false]);
  });

  test("the exit code follows the worst finding", () => {
    const warningOnly = report([finding({ severity: "warning" })]);
    expect(exitCodeFor(warningOnly, "error")).toBe(0);
    expect(exitCodeFor(warningOnly, "warning")).toBe(1);
    expect(exitCodeFor(report([]), "note")).toBe(0);
    expect(exitCodeFor(report([finding()]), "never")).toBe(0);
  });

  test("findings are ordered errors first, then by file and line", () => {
    const ordered = orderFindings([
      finding({ severity: "info", file: "a", line: 1 }),
      finding({ severity: "error", file: "b", line: 9 }),
      finding({ severity: "error", file: "b", line: 2 }),
      finding({ severity: "warning", file: undefined, line: undefined }),
    ]);
    expect(ordered.map((f) => `${f.severity}:${f.file}:${f.line}`)).toEqual(["error:b:2", "error:b:9", "warning:undefined:undefined", "info:a:1"]);
  });

  test("the summary line", () => {
    expect(summaryLine(report([finding(), finding({ severity: "info" })]))).toBe("1 error, 0 warnings and 1 note in 1 bundle (the structural preview)");
    expect(summaryLine(report([], { target: "prod" }))).toBe('0 errors, 0 warnings and 0 notes in 1 bundle (target "prod")');
  });
});

describe("formats (#348)", () => {
  test("text: location, message and check, then a summary; colour only when asked", () => {
    const text = formatText(report([finding()]), false);
    expect(text).toBe(
      "bundle (demo)\n  error   bundle/databricks.yml:12:5  File not found: ./src/a.py  [missing_file]\n\n1 error, 0 warnings and 0 notes in 1 bundle (the structural preview)\n",
    );
    expect(formatText(report([finding()]), true)).toContain("\x1b[31merror  \x1b[0m");
    expect(formatText(report([]), false)).toContain("  no problems");
  });

  test("text: control characters from a bundle never reach the terminal", () => {
    const text = formatText(report([finding({ message: "a\x1b[2Jb\x07c\nd" })]), false);
    expect(text).toContain("ab");
    expect(text).not.toMatch(/\x1b\[2J|\x07/);
    expect(text).toContain("c d");
  });

  test("text: a bundle that failed validate says so", () => {
    const text = formatText({ ...report([]), bundles: [{ path: "x", validated: false, findings: [finding({ code: "cli_diagnostic" })], ignored: [], notChecked: [] }] }, false);
    expect(text).toContain("bundle validate failed");
  });

  test("json: a schema version, counts and every finding", () => {
    const json = JSON.parse(formatJson(report([finding(), finding({ severity: "warning" })]), "error"));
    expect(json).toMatchObject({
      schemaVersion: 1,
      tool: { name: "databricks-bundle-inspector", version: "1.2.3" },
      databricksCli: { version: "v1.27.0" },
      failOn: "error",
      target: null,
      summary: { errors: 1, warnings: 1, notes: 0, bundles: 1 },
    });
    expect(JSON.parse(formatJson(report([], { target: "prod" }), "error")).target).toBe("prod");
    expect(json.bundles[0].findings).toHaveLength(2);
    expect(JSON.stringify(json)).not.toContain("/usr/local/bin");
  });

  test("markdown: names, messages and paths from a bundle are text, never links, HTML or mentions", () => {
    const md = formatMarkdown({
      ...report([finding({ message: "[click](https://e.test) <img src=x> @team", file: "a`b|c.yml" })]),
      bundles: [{ path: "bundle", name: "@org/x [y](z)", validated: true, findings: [finding({ message: "[click](https://e.test) <img src=x> @team", file: "a`b|c.yml" })], ignored: [], notChecked: [] }],
    });
    expect(md).toContain("\\[click\\](https:\u200b//e.test) &lt;img src=x&gt; @​team");
    expect(md).toContain("(@​org/x \\[y\\](z))");
    expect(md).toContain("`` a`b\\|c.yml:12:5 ``");
    expect(md).toContain("[missing\\_file](https://example.test/docs/checks.md#missing_file)");
  });

  test("github: one annotation per finding, on its file and line", () => {
    expect(formatGithub(report([finding(), finding({ severity: "info", file: undefined, line: undefined, column: undefined, message: "Bundle-wide" })]))).toBe(
      [
        // A message keeps its `:`; only properties escape it.
        "::error file=bundle/databricks.yml,line=12,col=5,title=missing_file (bundle)::File not found: ./src/a.py",
        "::notice title=missing_file (bundle)::Bundle-wide (bundle (demo))",
        "Databricks Bundle Inspector: 1 error, 0 warnings and 1 note in 1 bundle (the structural preview)",
        "",
      ].join("\n"),
    );
  });

  test("github: an annotation names the file as GitHub looks it up, and the title the bundle as the report does", () => {
    const annotation = formatReport(report([finding({ file: "databricks.yml", line: 4 })]), "github", "error", false, false, (file) => `teams/shop/${file}`).split("\n")[0]!;
    expect(annotation).toMatch(/^::error file=teams\/shop\/databricks\.yml,line=4,/);
    expect(formatReport(report([finding({ file: "databricks.yml" })]), "text", "error", false, false, (file) => `teams/shop/${file}`)).not.toContain("teams/shop");
  });

  test("github: text from a bundle can't end the command, start another, or mention anyone", () => {
    const out = formatGithub(
      report([finding({ message: "bad\n::error::injected\r\n%0A @team", file: "a,b:c\n::warning::x.yml" })]),
    );
    const lines = out.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines.filter((line) => line.startsWith("::"))).toHaveLength(1);
    expect(lines[0]).toContain("file=a%2Cb%3Ac%0A%3A%3Awarning%3A%3Ax.yml");
    expect(lines[0]).toContain("::bad%0A::error::injected%0D%0A%250A @​team");
  });

  test("GitHub's escaping rules", () => {
    expect(escapeCommandData("50% a\r\nb")).toBe("50%25 a%0D%0Ab");
    expect(escapeCommandProperty("a:b,c%")).toBe("a%3Ab%2Cc%25");
  });

  test("other formats never print a line that GitHub would run as a command", () => {
    const tricky = report([finding({ message: "x", file: "::error::f" })], {
      bundles: [{ path: "::add-mask::secret", name: "::stop-commands::t", validated: true, findings: [finding({ message: "\n::error::m" })], ignored: [], notChecked: [] }],
    });
    for (const format of ["text", "json", "markdown"] as const) {
      const out = formatReport(tricky, format, "error", false);
      expect(out.split("\n").filter((line) => /^\s*::/.test(line))).toEqual([]);
    }
    expect(neutraliseCommands("::a\n  ::b\nok :: c")).toBe(":​:a\n  :​:b\nok :: c");
  });
});

describe("signing in again after a refused sign-in (#719)", () => {
  test.each([
    [undefined, "databricks auth login"],
    ["DEFAULT", "databricks auth login --profile DEFAULT"],
    ["prod-eu_2", "databricks auth login --profile prod-eu_2"],
    ["my team", "databricks auth login --profile 'my team'"],
    ["it's", "databricks auth login --profile 'it'\\''s'"],
  ])("profile %p: %s", (profile, command) => {
    expect(signInCommand(profile)).toBe(command);
  });
});

describe("a failed bundle validate (#348)", () => {
  const failed = (diagnostics: Array<{ severity: "error" | "warning"; message: string; path?: string; line?: number }>, details?: string) => ({
    ok: false as const,
    error: { bundleDir: "/b", bundleName: "b", error: "Failed to validate Databricks bundle.", ...(details ? { details } : {}), diagnostics },
  });

  test("always fails: when the CLI printed only warnings, its failure is an error too", () => {
    const findings = findingsFromFailedValidate(failed([{ severity: "warning", message: "odd", path: "databricks.yml", line: 3 }], "warning: odd\nerror: boom"), "/b", "/b", "1.0.0");
    expect(findings.map((f) => `${f.severity}:${f.message}`)).toEqual(["error:Failed to validate Databricks bundle. boom", "warning:odd"]);
  });

  test("an error diagnostic is enough on its own", () => {
    const findings = findingsFromFailedValidate(failed([{ severity: "error", message: "bad" }]), "/b", "/b", "1.0.0");
    expect(findings.map((f) => `${f.severity}:${f.message}`)).toEqual(["error:bad"]);
  });

  test("the CLI's error line, not a warning before it", () => {
    expect(cliErrorLine("warning: x\nerror: the reason\nmore")).toBe("the reason");
    expect(cliErrorLine("just one line")).toBe("just one line");
  });
});

describe("findings in the command line's words (#348)", () => {
  test("a path that uses a variable says to check it with --target, not in the graph", () => {
    const finding = findingFromIssue(
      { id: "1", severity: "info", kind: "path_not_checked", title: 'Not checked: "${var.nb}" uses a variable, so the file isn\'t known yet. Pick a target in the graph to check it.' },
      "/b",
      "1.0.0",
    );
    expect(finding.message).toBe('Not checked: "${var.nb}" uses a variable, so the file isn\'t known yet. Use --target to check it.');
  });

  test("other findings keep their words", () => {
    const title = "Pick a target in the graph to check it.";
    expect(findingFromIssue({ id: "1", severity: "info", kind: "unused_parameter", title }, "/b", "1.0.0").message).toBe(title);
  });
});

describe("what the extension shows that the command line used to leave out", () => {
  test("a title that ends a sentence joins its detail without a stray full stop", () => {
    const issue = { id: "1", severity: "warning" as const, kind: "missing_file" as const, title: "Not in the job's Git repository, so deploy may fail.", detail: "./src/etl" };
    expect(findingFromIssue(issue, "/b", "1.0.0").message).toBe("Not in the job's Git repository, so deploy may fail: ./src/etl");
    expect(findingFromIssue({ ...issue, title: "Missing local library" }, "/b", "1.0.0").message).toBe("Missing local library: ./src/etl");
  });

  test("the fix advice, in --target words, but not the generic advice on a CLI diagnostic", () => {
    const fixed = findingFromIssue(
      { id: "1", severity: "info", kind: "environments_not_checked", title: "t", fixHint: "Pick a target in the graph to check it." },
      "/b",
      "1.0.0",
    );
    expect(fixed.fix).toBe("Use --target to check it.");
    const generic = findingFromIssue(
      { id: "2", severity: "warning", kind: "cli_diagnostic", title: "t", fixHint: "Review the Databricks CLI validation diagnostic." },
      "/b",
      "1.0.0",
    );
    expect(generic).not.toHaveProperty("fix");
  });

  test("every format prints the fix advice", () => {
    const withFix = report([finding({ fix: "Create the file." })]);
    expect(formatText(withFix, false)).toContain("\n          fix: Create the file.\n");
    expect(formatMarkdown(withFix)).toContain("File not found: ./src/a.py<br>Fix: Create the file. |");
    expect(formatGithub(withFix)).toContain("File not found: ./src/a.py%0AFix: Create the file.");
    expect(JSON.parse(formatJson(withFix, "error")).bundles[0].findings[0].fix).toBe("Create the file.");
  });

  test("a job written only under a target is a note that says to check it with --target", () => {
    const [one, several] = targetOnlyJobFindings(
      [
        { jobKey: "nightly", targets: ["prod"], location: { file: "/b/databricks.yml", line: 9, column: 7 } },
        { jobKey: "weekly", targets: ["dev", "staging", "prod"] },
      ],
      "/b",
      "1.0.0",
    );
    expect(one).toMatchObject({
      severity: "info",
      code: "job_only_in_target",
      message: 'Job "nightly" is only in target "prod": check it with --target prod.',
      file: "databricks.yml",
      line: 9,
      resource: "resources.jobs.nightly",
    });
    expect(several?.message).toBe('Job "weekly" is only in targets "dev", "staging" and "prod": check it with --target and one of them.');
    expect(several).not.toHaveProperty("file");
  });

  test("jobs defined in Python are listed as not checked", () => {
    expect(pythonResourcesNotChecked({ python: { resources: ["resources:load_resources"] } })).toEqual([
      expect.objectContaining({ reason: "python_resources" }),
    ]);
    expect(pythonResourcesNotChecked({ python: { resources: [] } })).toEqual([]);
    expect(pythonResourcesNotChecked({})).toEqual([]);
    expect(pythonResourcesNotChecked(undefined)).toEqual([]);
  });
});

describe("the npm package (#348)", () => {
  test("has the extension's version, so one tag publishes both", () => {
    const root = path.resolve(__dirname, "../../../..");
    const extension = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const cli = JSON.parse(readFileSync(path.join(root, "cli/package.json"), "utf8"));
    expect(cli.version).toBe(extension.version);
    expect(cli.engines.node).toBe(">=22");
    expect(cli.dependencies ?? {}).toEqual({});
    expect(cli.bin).toEqual({ "databricks-bundle-inspector": "dist/cli.cjs", dabi: "dist/cli.cjs" });
  });
});

describe("not checked (#647)", () => {
  const entries = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ reason: "code_in_workspace" as const, message: `Code outside the bundle isn't read: /Workspace/n${i} (task t).`, task: "t" }));
  const withNotChecked = (count: number): CheckReport => ({
    ...report([]),
    bundles: [{ path: "bundle", name: "demo", validated: true, findings: [], ignored: [], notChecked: entries(count) }],
  });

  test("text: no problems, then what wasn't checked, up to five", () => {
    const text = formatText(withNotChecked(7), false);
    expect(text).toContain("  no problems\n  not checked  Code outside the bundle isn't read: /Workspace/n0 (task t).");
    expect(text).toContain("  not checked  ...and 2 more (--format json lists every one)");
    expect(text).not.toContain("/Workspace/n5");
  });

  test("markdown: a Not checked list after No problems", () => {
    expect(formatMarkdown(withNotChecked(1))).toContain("No problems.\n\nNot checked:\n\n- Code outside the bundle isn't read: /Workspace/n0 (task t).");
  });

  test("json: every entry, and the schema version stays 1 (fields are only added)", () => {
    const json = JSON.parse(formatJson(withNotChecked(7), "error"));
    expect(json.schemaVersion).toBe(1);
    expect(json.bundles[0].notChecked).toHaveLength(7);
  });

  test("a bundle with nothing to say prints no Not checked lines", () => {
    expect(formatText(withNotChecked(0), false)).not.toContain("not checked");
    expect(formatMarkdown(withNotChecked(0))).not.toContain("Not checked");
  });
});

describe("findings a comment hides (#760)", () => {
  const hidden = finding({ message: "File not found: ./src/later.py", line: 20 });
  const withHidden = (findings: Finding[] = []): CheckReport => ({
    ...report([]),
    bundles: [{ path: "bundle", name: "demo", validated: true, findings, ignored: [hidden], notChecked: [] }],
  });

  test("never fail the command, at any --fail-on", () => {
    for (const failOn of ["error", "warning", "note", "never"] as const) expect(exitCodeFor(withHidden(), failOn)).toBe(0);
    expect(exitCodeFor(withHidden([finding()]), "error")).toBe(1);
  });

  test("text: counted in the bundle and the summary, listed with --show-ignored", () => {
    const counted = formatText(withHidden(), false);
    expect(counted).toContain("  no problems\n  1 ignored  (--show-ignored lists them)\n");
    expect(counted).toContain("0 errors, 0 warnings and 0 notes in 1 bundle (the structural preview), 1 ignored");
    expect(counted).not.toContain("later.py");
    expect(formatText(withHidden(), false, true)).toContain("  1 ignored\n  ignored error   bundle/databricks.yml:20:5  File not found: ./src/later.py  [missing_file]\n");
    expect(formatText(withHidden(), true, true)).toContain("\x1b[90m  ignored error");
    expect(parseCliArgs(["check", "--show-ignored"])).toMatchObject({ showIgnored: true });
  });

  test("json and markdown list them apart, github only counts them", () => {
    const json = JSON.parse(formatJson(withHidden(), "error")) as { summary: object; bundles: Array<{ findings: Finding[]; ignored: Finding[] }> };
    expect(json.summary).toMatchObject({ errors: 0, ignored: 1 });
    expect(json.bundles[0]!.findings).toEqual([]);
    expect(json.bundles[0]!.ignored).toEqual([hidden]);
    const markdown = formatMarkdown(withHidden());
    expect(markdown).toContain("structural preview, 1 ignored.");
    expect(markdown).toMatch(/No problems\.\n\nIgnored by a comment, not counted above:\n\n\| Severity[^]*later\.py/);
    const github = formatGithub(withHidden());
    expect(github).not.toContain("::error");
    expect(github).toContain(", 1 ignored");
  });

  test("with none, nothing is said", () => {
    for (const format of ["text", "markdown", "github"] as const) expect(formatReport(report([finding()]), format, "error", false)).not.toContain("ignored");
  });
});
