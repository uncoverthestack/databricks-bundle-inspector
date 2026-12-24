Fixed

- **No error for a package with a space around it on Databricks CLI v1.32.0 and later** ([#1236](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1236)). `dependencies: [" pandas==2.0"]` in a job environment was reported as a missing file, which is how older CLIs read it: there the deploy still fails, and the error stays.
