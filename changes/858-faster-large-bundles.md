Changed

- **Checks of large bundles are faster** ([#858](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/858)). The check after a save reads unchanged Python files from memory instead of parsing them again, each file's code is prepared once for all its checks, and the overview no longer searches the whole bundle once per job. On a generated bundle of 1,000 tasks, the check after a save takes about 0.7 s instead of 1.9 s. Findings are unchanged.
