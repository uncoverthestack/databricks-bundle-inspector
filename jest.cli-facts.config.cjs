/** What the next deploy does with every setting, against docs/databricks-cli-facts.txt (#1137). */
module.exports = {
  ...require("./jest.semantic-cli.config.cjs"),
  testMatch: ["<rootDir>/src/test/integration/cliFacts.integration.test.ts"],
};
