Added

- **Bundle Changes shows what changed in the bundle's own settings** ([#1136](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1136)). A changed variable, workspace folder, `run_as`, permission or target has a row of its own, with the old and new value, a link to its line and the resources that use it. When a deploy would no longer find what it deployed before, such as after renaming the bundle, the row says that it may create a second copy.
