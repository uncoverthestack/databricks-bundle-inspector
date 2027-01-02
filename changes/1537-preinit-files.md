Fixed

- **A file that a `preinit` script may write is no longer reported as missing** ([#1537](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1537)). The Databricks CLI runs that script before it looks for the file, and the inspector never runs it, so it now says "Not checked".
