Fixed

- **A notebook's saved environment is no longer read as code** ([#1371](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1371)). Databricks saves a serverless notebook's environment as a `# /// script` block above the first cell. When that cell starts with `%run` or `%sql`, the inspector misread it: it could say that a widget may not be set or that the cell isn't SQL, and it missed a `%sql` parameter that nothing sets.
