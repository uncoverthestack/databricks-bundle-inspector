Fixed

- **An update to the Databricks CLI is seen without reloading VS Code** ([#855](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/855)). After updating the CLI in a terminal, the checks kept the old version's rules, such as which notebook headers it accepts, until VS Code reloaded. Each check now asks the CLI for its version.
