Fixed

- **The `sync.include` pattern an upload warning suggests now brings the file back** ([#882](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/882)). It was the path as written next to the reference, such as `../src/ignored.py` in `resources/jobs.yml` or `../helpers/helper` in a `%run`, which `sync.include` doesn't match, as it reads patterns from the bundle root. It is now the file's path from the bundle root, such as `src/ignored.py` or `helpers/helper.py` (checked with `bundle sync --dry-run`, Databricks CLI v1.30.0).
