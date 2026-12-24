const semanticCliConfig = require("./jest.semantic-cli.config.cjs");

/** @type {import("jest").Config} */
module.exports = {
  ...semanticCliConfig,
  testMatch: [
    "<rootDir>/src/test/integration/schemaCoverage.integration.test.ts",
    // The bundle diff on every setting in the schema (#102).
    "<rootDir>/src/test/integration/bundleDiffSettings.integration.test.ts",
    "<rootDir>/src/test/integration/bundleDiffTargets.integration.test.ts",
    "<rootDir>/src/test/integration/bundleDiffLayers.integration.test.ts",
    "<rootDir>/src/test/integration/bundleDiffDrawn.integration.test.ts",
    "<rootDir>/src/test/integration/bundleDiffWords.integration.test.ts",
  ],
};
