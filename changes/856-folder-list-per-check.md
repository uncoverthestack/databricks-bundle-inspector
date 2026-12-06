Fixed

- **A file renamed only in letter case is seen when two bundles are checked at once** ([#856](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/856)). A check that started while another was running could use that check's older list of a folder's files and report a wrong-case path that was already fixed.
