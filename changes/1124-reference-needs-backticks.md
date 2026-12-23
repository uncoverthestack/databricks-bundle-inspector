Added

- **A hyphenated name without backticks in a `{{...}}` reference is now reported** ([#1124](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1124)). `{{tasks.my-load.values.rows}}` passes validate and deploy, and the task then gets that text instead of the value. The finding shows the right form, ``{{tasks.`my-load`.values.rows}}``. In a condition or a loop's inputs, where deploy fails, it is an error.
