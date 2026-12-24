Added

- **A note for a parameter another job doesn't use** ([#640](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/640)). When a Run Job task passes a name that the called job doesn't declare or read, such as `colour` for `color`, every run succeeds and the value is ignored. The note says so on that line, and names the parameter you may have meant. It only appears when the inspector can read everything the called job uses.
