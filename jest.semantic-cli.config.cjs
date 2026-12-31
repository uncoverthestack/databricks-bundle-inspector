// Runtime end-of-support findings depend on the day (#485): tests run on a fixed one, so a
// fixture's note doesn't turn into a warning when a real date passes. Workers inherit it.
process.env.DATABRICKS_BUNDLE_INSPECTOR_TODAY ??= "2026-11-24";

const { createDefaultPreset } = require("ts-jest");

const tsJestPreset = createDefaultPreset();

/** @type {import("jest").Config} */
module.exports = {
  testEnvironment: "node",
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        tsconfig: "tsconfig.jest.json",
      },
    ],
  },
  testMatch: [
    "<rootDir>/src/test/integration/nameSuggestions.integration.test.ts",
    "<rootDir>/src/test/integration/bundleReviewReport.integration.test.ts",
    "<rootDir>/src/test/integration/releaseChanges.integration.test.ts",
    "<rootDir>/src/test/integration/semanticCli.integration.test.ts",
    "<rootDir>/src/test/integration/bundleCodeNotRun.integration.test.ts",
    "<rootDir>/src/test/integration/bundleFolderUntouched.integration.test.ts",
    "<rootDir>/src/test/integration/realTargetPaths.integration.test.ts",
    "<rootDir>/src/test/integration/realTargetFallback.integration.test.ts",
    "<rootDir>/src/test/integration/cliMessages.integration.test.ts",
    "<rootDir>/src/test/integration/verifyCliPath.integration.test.ts",
    "<rootDir>/src/test/integration/signInProfilesCli.integration.test.ts",
    "<rootDir>/src/test/integration/noCredentialLeaks.integration.test.ts",
    "<rootDir>/src/test/integration/quickFix.integration.test.ts",
    "<rootDir>/src/test/integration/pathSuggestion.integration.test.ts",
    "<rootDir>/src/test/integration/targetOverrideLocation.integration.test.ts",
    "<rootDir>/src/test/integration/pathNotChecked.integration.test.ts",
    "<rootDir>/src/test/integration/pipelineView.integration.test.ts",
    "<rootDir>/src/test/integration/variableFields.integration.test.ts",
    "<rootDir>/src/test/integration/computeSettings.integration.test.ts",
    "<rootDir>/src/test/integration/jobEnvironments.integration.test.ts",
    "<rootDir>/src/test/integration/targetChecks.integration.test.ts",
    "<rootDir>/src/test/integration/cli.integration.test.ts",
    "<rootDir>/src/test/integration/liveTestedBundles.integration.test.ts",
    "<rootDir>/src/test/integration/nearMisses.integration.test.ts",
    "<rootDir>/src/test/integration/uploadFolder.integration.test.ts",
    "<rootDir>/src/test/integration/perfBundle.integration.test.ts",
    "<rootDir>/src/test/integration/bundleDiffGit.integration.test.ts",
    "<rootDir>/src/test/integration/cliChanges.integration.test.ts",
    "<rootDir>/src/test/integration/cliWording.integration.test.ts",
  ],
  modulePathIgnorePatterns: ["<rootDir>/.vscode-test/", "<rootDir>/out/"],
  verbose: true,
  clearMocks: true,
  setupFilesAfterEnv: ["<rootDir>/src/test/setup.ts"],
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
    "^vscode$": "<rootDir>/src/test/__mocks__/vscode.ts",
  },
  testTimeout: 45_000,
};
