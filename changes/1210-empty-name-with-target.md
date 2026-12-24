Fixed

- **An empty bundle name in `root_path` is reported with a target picked too** ([#1210](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1210)). Such a bundle deploys to a folder that other bundles may use, and can delete what they deployed. `check --target prod` and the panel for a target said nothing, and neither does the Databricks CLI.
