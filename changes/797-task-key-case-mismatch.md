Added

- **Warns when a target's task key differs from the job's only in letter case** ([#797](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/797)). Task keys are case sensitive, so `Load` in a target beside `load` in the job adds a second task instead of changing the first: deploy passes, and the job runs both. The warning names the key the target may mean. Every target is checked from the files as written, without signing in.
