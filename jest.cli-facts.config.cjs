/** What the next deploy does with every setting, against docs/databricks-cli-facts.txt (#1137), and with resources that refer to each other (#1232). */
module.exports = {
  ...require("./jest.semantic-cli.config.cjs"),
  testMatch: ["<rootDir>/src/test/integration/cliFacts.integration.test.ts", "<rootDir>/src/test/integration/recreatedByReference.integration.test.ts"],
};
