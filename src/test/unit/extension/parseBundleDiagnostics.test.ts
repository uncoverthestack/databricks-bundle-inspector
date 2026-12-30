import { describe, it, expect } from "@jest/globals";
import {
  parseAvailableTargets,
  parseBundleDiagnostics,
} from "../../../bundle/parseBundleDiagnostics.js";

const PROBE = "__bundle_inspector_probe__";

describe("parseBundleDiagnostics", () => {
  it("returns empty array for empty stderr", () => {
    expect(parseBundleDiagnostics("", PROBE)).toEqual([]);
  });

  it("filters out the probe target error", () => {
    const stderr = `Error: ${PROBE}: no such target. Available targets: dev, prod`;
    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([]);
  });

  // cmd/root/stale_version.go, CLI v1.20.0 and later (#1383). With an install command, or the docs.
  it.each(["To upgrade, run: brew upgrade databricks", "See https://docs.databricks.com/dev-tools/cli/install.html to upgrade."])(
    "leaves out the CLI's note about its own age, and keeps what comes after it: %s", (advice) => {
      const note = `Warning: this version of the Databricks CLI was built on 2026-06-24 and is more than 6 months old. We strongly recommend updating to the latest version.\n${advice}\n`;
      expect(parseBundleDiagnostics(note, PROBE)).toEqual([]);
      expect(parseBundleDiagnostics(`${note}\nWarning: unknown field: includ\n  in databricks.yml:4:1`, PROBE)).toEqual([
        { severity: "warning", message: "unknown field: includ", path: "databricks.yml", line: 4, column: 1 },
      ]);
    });

  it("near miss (cli_diagnostic): keeps other warnings that name the CLI", () => {
    expect(parseBundleDiagnostics("Warning: this version of the Databricks CLI can't read the field", PROBE)).toHaveLength(1);
  });

  it("parses a warning with location", () => {
    const stderr = `Warning: unknown field: includ\n  in databricks.yml:4:1`;
    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      { severity: "warning", message: "unknown field: includ", path: "databricks.yml", line: 4, column: 1 },
    ]);
  });

  it("parses an error with location", () => {
    const stderr = `Error: field is required\n  in resources/job.yml:10:5`;
    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      { severity: "error", message: "field is required", path: "resources/job.yml", line: 10, column: 5 },
    ]);
  });

  it("parses a diagnostic without a location line", () => {
    const stderr = `Warning: no default target set`;
    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      { severity: "warning", message: "no default target set" },
    ]);
  });

  it("parses multiple diagnostics and filters probe error", () => {
    const stderr = [
      `Warning: unknown field: includ`,
      `  in databricks.yml:4:1`,
      ``,
      `Error: ${PROBE}: no such target. Available targets: dev, prod`,
    ].join("\n");

    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      { severity: "warning", message: "unknown field: includ", path: "databricks.yml", line: 4, column: 1 },
    ]);
  });

  it("parses multiple real diagnostics", () => {
    const stderr = [
      `Warning: unknown field: includ`,
      `  in databricks.yml:4:1`,
      `Error: field is required`,
      `  in resources/job.yml:2:1`,
    ].join("\n");

    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      { severity: "warning", message: "unknown field: includ", path: "databricks.yml", line: 4, column: 1 },
      { severity: "error", message: "field is required", path: "resources/job.yml", line: 2, column: 1 },
    ]);
  });

  // Captured verbatim from `databricks bundle validate` (identical on 0.270.1 through 1.17.0).
  // Resource-scoped diagnostics carry an `at <yaml.path>` line before the location,
  // and a diagnostic can list more than one location.
  it("parses resource-scoped diagnostics from real CLI output", () => {
    const stderr = [
      `Warning: unknown field: bogus_top`,
      `  in databricks.yml:3:1`,
      ``,
      `Warning: unknown field: bogus_field`,
      `  at resources.jobs.j1`,
      `  in resources/jobs.yml:5:7`,
      ``,
      `Warning: unknown field: bogus_task_field`,
      `  at resources.jobs.j1.tasks[0]`,
      `  in resources/jobs.yml:10:11`,
      ``,
      `Error: multiple resources or scripts have been defined with the same key: j1`,
      `  at resources.jobs.j1`,
      `  in resources/jobs.yml:4:7`,
      `     resources/more.yml:4:7`,
      ``,
    ].join("\n");

    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      { severity: "warning", message: "unknown field: bogus_top", path: "databricks.yml", line: 3, column: 1 },
      {
        severity: "warning",
        message: "unknown field: bogus_field",
        yamlPath: "resources.jobs.j1",
        path: "resources/jobs.yml",
        line: 5,
        column: 7,
      },
      {
        severity: "warning",
        message: "unknown field: bogus_task_field",
        yamlPath: "resources.jobs.j1.tasks[0]",
        path: "resources/jobs.yml",
        line: 10,
        column: 11,
      },
      {
        severity: "error",
        message: "multiple resources or scripts have been defined with the same key: j1",
        yamlPath: "resources.jobs.j1",
        path: "resources/jobs.yml",
        line: 4,
        column: 7,
      },
    ]);
  });

  it("keeps the yaml path when a diagnostic has no file location", () => {
    const stderr = `Warning: something is off\n  at resources.jobs.j1`;
    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      { severity: "warning", message: "something is off", yamlPath: "resources.jobs.j1" },
    ]);
  });

  it("parses failed to load yaml line errors on databricks.yml and included files", () => {
    const stderr = [
      "Error: failed to load /tmp/bundle/databricks.yml: yaml: line 4: did not find expected node content",
      "Error: failed to load /tmp/bundle/resources/job.yml: yaml: line 5: did not find expected ',' or ']'",
    ].join("\n");

    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      {
        severity: "error",
        message: "failed to load /tmp/bundle/databricks.yml: yaml: line 4: did not find expected node content",
        path: "/tmp/bundle/databricks.yml",
        line: 4,
      },
      {
        severity: "error",
        message: "failed to load /tmp/bundle/resources/job.yml: yaml: line 5: did not find expected ',' or ']'",
        path: "/tmp/bundle/resources/job.yml",
        line: 5,
      },
    ]);
  });

  it("parses failed to load yaml errors with file, line, and column in parentheses", () => {
    const stderr =
      "Error: failed to load /tmp/bundle/databricks.yml: yaml (/tmp/bundle/databricks.yml:3:7): map merge requires map or sequence of maps as the value";

    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      {
        severity: "error",
        message:
          "failed to load /tmp/bundle/databricks.yml: yaml (/tmp/bundle/databricks.yml:3:7): map merge requires map or sequence of maps as the value",
        path: "/tmp/bundle/databricks.yml",
        line: 3,
        column: 7,
      },
    ]);
  });

  // Printed by CLI v1.34.0 with a target, 2026-12-30; names replaced (#1419).
  describe("a message of several lines, with its place after the last one (#1419)", () => {
    const BUNDLE_NAME = [
      "Warning: Please do not use variable interpolation in the name of your bundle. The name of your bundle",
      "is a part of the path at which your bundle state is stored at by default. Parameterizing it at",
      "runtime can have unexpected consequences like duplicate deployments or resources not being",
      "cleaned up during bundle destroy.",
      "  at bundle.name",
      "  in databricks.yml:2:9",
      "",
    ];
    const RUN_AS = [
      "Error: apps do not support a setting a run_as user that is different from the owner.",
      "Current identity: ana@example.com. Run as identity: 11111111-2222-3333-4444-555555555555.",
      "See https://docs.databricks.com/dev-tools/bundles/run-as.html to learn more about the run_as property.",
      "  in databricks.yml:7:5",
      "",
    ];

    it("gets its place, and the whole sentence", () => {
      expect(parseBundleDiagnostics(BUNDLE_NAME.join("\n"), PROBE)).toEqual([
        {
          severity: "warning",
          message:
            "Please do not use variable interpolation in the name of your bundle. The name of your bundle is a part of the path at which your bundle state is stored at by default. Parameterizing it at runtime can have unexpected consequences like duplicate deployments or resources not being cleaned up during bundle destroy.",
          path: "databricks.yml",
          line: 2,
          column: 9,
          yamlPath: "bundle.name",
        },
      ]);
    });

    it("leaves out the sentence that names who is signed in", () => {
      expect(parseBundleDiagnostics([...RUN_AS, ...BUNDLE_NAME].join("\n"), PROBE)).toEqual([
        { severity: "error", message: "apps do not support a setting a run_as user that is different from the owner.", path: "databricks.yml", line: 7, column: 5 },
        expect.objectContaining({ severity: "warning", path: "databricks.yml", line: 2 }),
      ]);
    });

    it("finds a place below blank lines and an example", () => {
      const advice = [
        "Recommendation: permissions section should explicitly include the current deployment identity 'ana@example.com' or one of its groups",
        "If it is not included, CAN_MANAGE permissions are only applied if the present identity is used to deploy.",
        "",
        "Consider using a adding a top-level permissions section such as the following:",
        "",
        "  permissions:",
        "    - user_name: ana@example.com",
        "      level: CAN_MANAGE",
        "",
        "See https://docs.databricks.com/dev-tools/bundles/permissions.html to learn more about permission configuration.",
        "  in databricks.yml:4:3",
      ];
      expect(parseBundleDiagnostics(advice.join("\n"), PROBE)).toEqual([
        expect.objectContaining({ severity: "info", path: "databricks.yml", line: 4, column: 3 }),
      ]);
    });

    it("near miss: a message with no place never takes the next one's, and keeps its first line", () => {
      const without = ['Error: notebook "src/a" not found. Local notebook references are expected', "to contain one of the following file extensions: [.py, .sql]", ""];
      expect(parseBundleDiagnostics([...without, ...RUN_AS].join("\n"), PROBE)).toEqual([
        { severity: "error", message: 'notebook "src/a" not found. Local notebook references are expected' },
        expect.objectContaining({ path: "databricks.yml", line: 7 }),
      ]);
      expect(parseBundleDiagnostics(without.join("\n"), PROBE)).toHaveLength(1);
    });
  });

  it("parses failed to load yaml unmarshal errors with indented line details", () => {
    const stderr = [
      "Error: failed to load /tmp/bundle/databricks.yml: yaml: unmarshal errors:",
      "  line 4: cannot unmarshal !!str `foo` into map[string]interface {}",
      "  line 9: field unknown_thing not found",
    ].join("\n");

    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      {
        severity: "error",
        message: "failed to load /tmp/bundle/databricks.yml: yaml: unmarshal errors:",
        path: "/tmp/bundle/databricks.yml",
        line: 4,
      },
    ]);
  });

  // Printed by CLI v1.34.0 for a file saved as Windows-1252, and one with a control character (#1423).
  it.each(["invalid leading UTF-8 octet (value: 252)", "control characters are not allowed (value: 11)"])(
    "keeps the file of a yaml error that has no line: %s",
    (problem) => {
      for (const file of ["/tmp/bundle/resources/job.yml", "C:\\Users\\dev\\bundle\\resources\\job.yml"]) {
        const message = `failed to load ${file}: yaml: ${problem}`;
        expect(parseBundleDiagnostics(`Error: ${message}\n`, PROBE)).toEqual([{ severity: "error", message, path: file }]);
      }
    },
  );

  it("near miss: a file that didn't load for another reason than its yaml gets no place", () => {
    const message = "failed to load credentials: token expired";
    expect(parseBundleDiagnostics(`Error: ${message}`, PROBE)).toEqual([{ severity: "error", message }]);
  });

  it("preserves Windows drive letters in failed to load yaml errors", () => {
    const stderr = [
      "Error: failed to load C:\\Users\\dev\\bundle\\databricks.yml: yaml: line 12: mapping values are not allowed in this context",
      "Error: failed to load C:\\Users\\dev\\bundle\\resources\\job.yml: yaml (C:\\Users\\dev\\bundle\\resources\\job.yml:7:2): invalid map",
    ].join("\n");

    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      {
        severity: "error",
        message:
          "failed to load C:\\Users\\dev\\bundle\\databricks.yml: yaml: line 12: mapping values are not allowed in this context",
        path: "C:\\Users\\dev\\bundle\\databricks.yml",
        line: 12,
      },
      {
        severity: "error",
        message:
          "failed to load C:\\Users\\dev\\bundle\\resources\\job.yml: yaml (C:\\Users\\dev\\bundle\\resources\\job.yml:7:2): invalid map",
        path: "C:\\Users\\dev\\bundle\\resources\\job.yml",
        line: 7,
        column: 2,
      },
    ]);
  });
});

describe("parseBundleDiagnostics: CLI recommendations", () => {
  // `databricks bundle validate -t __bundle_inspector_probe__` on CLI v1.28.0, for a
  // resources/two.job.yml file that defines two jobs. Copied from the real output.
  const CLI_1_28_OUTPUT = [
    "Recommendation: define a single job in a file with the .job.yml extension.",
    "  at resources.jobs.a",
    "     resources.jobs.b",
    "  in resources/two.job.yml:4:7",
    "     resources/two.job.yml:6:7",
    "",
    "The following resources are defined or configured in this file:",
    "  - a (job)",
    "  - b (job)",
    "",
    "",
    `Error: ${PROBE}: no such target. Available targets: dev`,
    "",
    "Name: rec_probe",
    "",
    "Found 1 error and 1 recommendation",
  ].join("\n");

  it("reads a Recommendation as a note, with its first path and location", () => {
    expect(parseBundleDiagnostics(CLI_1_28_OUTPUT, PROBE)).toEqual([
      {
        severity: "info",
        message: "You have defined more than one job in this file. Define a single job in a file with the .job.yml extension.",
        yamlPath: "resources.jobs.a",
        path: "resources/two.job.yml",
        line: 4,
        column: 7,
      },
    ]);
  });

  // What each file defines, as CLI v1.33.0 lists it under the same advice.
  it.each([
    ["two of the type", "model serving endpoint", "model_serving_endpoint.yml", ["m1 (model_serving_endpoint)", "m2 (model_serving_endpoint)"], "You have defined more than one model serving endpoint in this file. "],
    ["two of the type and another", "job", "job.yaml", ["e (job)", "f (job)", "v (volume)"], "You have defined more than one job in this file. "],
    ["one of the type and another", "job", "job.yml", ["d (job)", "p (pipeline)"], "You have defined another type of resource in this file. "],
    ["only another type", "pipeline", "pipeline.yml", ["c (job)"], "You have defined another type of resource in this file. "],
  ])("says what the file defines: %s", (_case, type, extension, resources, found) => {
    const advice = `define a single ${type} in a file with the .${extension} extension.`;
    const stderr = [
      `Recommendation: ${advice}`,
      `  in resources/x.${extension}:4:7`,
      "",
      "The following resources are defined or configured in this file:",
      ...resources.map((resource) => `  - ${resource}`),
      "",
      "",
      // The next file's list is not read as this one's.
      "Recommendation: define a single job in a file with the .job.yml extension.",
      "  in resources/next.job.yml:4:7",
      "",
      "The following resources are defined or configured in this file:",
      "  - a (job)",
      "  - b (job)",
    ].join("\n");
    expect(parseBundleDiagnostics(stderr, PROBE)[0]?.message).toBe(`${found}D${advice.slice(1)}`);
  });

  it.each([2, 3, 10, 1000])("says the same for any number of one type: %i volumes", (count) => {
    const stderr = [
      "Recommendation: define a single volume in a file with the .volume.yml extension.",
      "  in resources/evidence.volume.yml:4:7",
      "",
      "The following resources are defined or configured in this file:",
      ...Array.from({ length: count }, (_, index) => `  - v${index} (volume)`),
    ].join("\n");
    expect(parseBundleDiagnostics(stderr, PROBE).map((d) => d.message)).toEqual([
      "You have defined more than one volume in this file. Define a single volume in a file with the .volume.yml extension.",
    ]);
  });

  it("keeps the CLI's text when it doesn't list what the file defines", () => {
    const advice = "define a single job in a file with the .job.yml extension.";
    const stderr = [`Recommendation: ${advice}`, "  in resources/two.job.yml:4:7", "", "Found 1 recommendation"].join("\n");
    expect(parseBundleDiagnostics(stderr, PROBE)[0]?.message).toBe(advice);
  });

  it("keeps each diagnostic's own level when errors, warnings and recommendations mix", () => {
    const stderr = [
      "Warning: unknown field: bogus",
      "  in databricks.yml:3:1",
      "Recommendation: a second piece of advice",
      "Error: field is required",
      "  in resources/job.yml:10:5",
    ].join("\n");
    expect(parseBundleDiagnostics(stderr, PROBE).map((d) => [d.severity, d.path ?? null])).toEqual([
      ["warning", "databricks.yml"],
      ["info", null],
      ["error", "resources/job.yml"],
    ]);
  });

  it("does not read other lines that start with the word as diagnostics", () => {
    const stderr = ["Recommendations: 2", "Recommendation:missing space", "Found 1 error and 1 recommendation"].join("\n");
    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([]);
  });

  it("leaves output with no recommendation as it was", () => {
    const stderr = `Warning: unknown field: includ\n  in databricks.yml:4:1\nError: ${PROBE}: no such target. Available targets: dev`;
    expect(parseBundleDiagnostics(stderr, PROBE)).toEqual([
      { severity: "warning", message: "unknown field: includ", path: "databricks.yml", line: 4, column: 1 },
    ]);
  });
});

describe("a location at the end of the sentence (#1358)", () => {
  const SENTENCE = "both 'environments' and 'targets' are specified; only 'targets' should be used";

  it("environments and targets together: the place is read, and the path leaves the sentence", () => {
    for (const file of ["/home/me/my shop/databricks.yml", "C:\\work\\shop\\databricks.yml"]) {
      expect(parseBundleDiagnostics(`Error: ${SENTENCE}: ${file}:16:3\n\n`, PROBE)).toEqual([{ severity: "error", message: SENTENCE, path: file, line: 16, column: 3 }]);
    }
  });

  it("any other sentence that ends like a location stays as it is", () => {
    for (const message of ["cannot reach https://example.test:443:1", `${SENTENCE}: somewhere`, "a: b.yml:1:2"]) {
      expect(parseBundleDiagnostics(`Error: ${message}\n`, PROBE)).toEqual([{ severity: "error", message }]);
    }
  });
});

describe("parseAvailableTargets", () => {
  it("extracts targets from the probe target error", () => {
    const stderr = `Error: ${PROBE}: no such target. Available targets: dev, prod`;

    expect(parseAvailableTargets(stderr)).toEqual(["dev", "prod"]);
  });

  it("returns an empty list when stderr has no target list", () => {
    expect(parseAvailableTargets("Warning: no default target set")).toEqual([]);
  });
});
