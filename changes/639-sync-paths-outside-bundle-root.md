Fixed

- **Upload and sync checks now follow `sync.paths` across target overrides and included files** ([#639](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/639)): `targets.<name>.sync.paths` such as `[".."]` were hidden once CLI validation normalized `sync.paths` to `["."]`, while `[".."]` inside a subfolder file like `resources/sync.yml` resolves to the bundle root. A target's `sync.paths` is added to the root's list, as the Databricks CLI does. When `sync.paths` reaches outside the bundle root or uses an unresolved variable, upload and sync checks are skipped with a single `check_incomplete` note when local file checks are affected.

Added

- **A file outside `sync.paths` is reported as not deployed** ([#639](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/639)). With `sync.paths` set to folders inside the bundle, such as `[src]`, a task, `%run`, pipeline glob or requirements file outside them gets `excluded_from_sync`, unless `sync.include` brings it back. Validate and deploy pass, and the run fails (checked live for notebook, Python file, `%run`, requirements file and pipeline folder). The suggested `sync.include` pattern is written from the bundle root.
