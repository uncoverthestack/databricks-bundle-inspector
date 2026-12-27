Added

- **A read-write endpoint that a new Lakebase branch already has is now reported** ([#1251](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1251)). Every new branch comes with one, so a deploy may refuse the bundle's own, and `validate` says nothing. The finding says what to set to take over the one that is there.
