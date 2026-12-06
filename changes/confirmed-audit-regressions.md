Fixed

- **Confirmed audit regressions** ([#864](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/864)).

- **Keep source indexing for CLI-accepted YAML**: duplicate keys use their last value and repeated aliases no longer cause false missing-file errors or lost locations. Nested includes do not load extra files, and Helm resource requests are not mistaken for unincluded Databricks resources.
- **Check resolved parameters and report target-only gaps**: complex parameter maps and lists supply their real names, defaults overridden by every target do not trigger false runtime or missing-field warnings, and tasks added by targets receive a coverage note.
- **Respect widget lifetimes and unknown helpers**: re-raising or unrelated exception handlers, mutated membership snapshots, widget removal before a local helper call, and widget creation in a later language cell no longer hide missing widgets. External task-value helpers are marked as not checked.
- **Normalize sync rules and CLI failures**: sync patterns use their defining folder; target-dependent upload checks say they need a target. Preview timeouts are setup failures, and development CLI builds are not rejected as obsolete releases.

Added

- **Serverless task libraries**: warn when a serverless task supplies task-level libraries that deployment refuses. Confirmed twice on Databricks CLI v1.30.0 with passing controls and verified cleanup.
