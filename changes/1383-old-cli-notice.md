Fixed

- **The Databricks CLI's note about its own age is no longer listed as a problem in the bundle** ([#1383](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1383)). Versions from v1.20.0 on warn once they are six months old. With `--fail-on warning`, that would have failed a bundle with no problems.
