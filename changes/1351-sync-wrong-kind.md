Fixed

- **A mistake in `sync` no longer stops the check** ([#1351](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1351)). `exclude: "*.tmp"` instead of a list, an empty `-` or a number in `exclude`, `include` or `paths` stopped the inspector, and `check` lost the findings of every other bundle too. It now reads the section as the Databricks CLI does, and shows the CLI's warning on its line.
