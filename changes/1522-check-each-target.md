Changed

- **With no target picked, every check now runs on each target's own version of the bundle** ([#1522](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1522)). A mistake that only one target has is found without picking it, and the message names the target: `Target "prod": File not found`. Paths, environments and references that come from a variable are checked with the value each target gives it. Some warnings that weren't true for any target are gone, such as a missing wheel that a target builds itself. Nothing signs in.
