Fixed

- **No more warnings about a mistake every target corrects** ([#1436](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1436)). With no target picked, a wrong path, reference, condition value, loop input or trigger time in a job was reported even when each target replaces it with a right one. It is now reported only if at least one target still has the mistake, or replaces it with another of the same kind.
