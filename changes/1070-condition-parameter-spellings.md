Fixed

- **The check for a condition whose job parameter default is not a number now reads `{{job.parameters.[name]}}` and backtick spellings** ([#1070](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1070)). They read the parameter like `{{job.parameters.name}}`, and a run fails the same way.
