Fixed

- **Confirmed audit regressions** ([#864](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/864)).

- **Keep source indexing for CLI-accepted YAML**: duplicate keys use their last value and repeated aliases no longer cause false missing-file errors or lost locations. Nested includes do not load extra files, and Helm resource requests are not mistaken for unincluded Databricks resources.
- **Check resolved parameters and report target-only gaps**: complex parameter maps and lists supply their real names, defaults overridden by every target do not trigger false runtime or missing-field warnings, and tasks added by targets receive a coverage note.
- **Respect widget lifetimes and unknown helpers**: handlers that always re-raise or catch an unrelated exception (such as `AnalysisException`), mutated membership snapshots, widget removal before a local helper call, and widget creation in a later language cell no longer hide missing widgets. External task-value helpers are marked as not checked. `except Py4JJavaError` and `Py4JError`, alone or in a tuple, and a `raise` under a condition still count as fallbacks, as they did in serverless job runs.
- **Normalize sync rules and CLI failures**: sync patterns are joined to their defining folder as the CLI joins them, so a `!` pattern below the bundle root no longer re-includes a file; target-dependent upload checks say they need a target. Preview timeouts are setup failures, and development CLI builds are not rejected as obsolete releases.

Added

- **Serverless task libraries**: report a serverless notebook, Python script, wheel or JAR task that supplies task-level libraries, which deployment refuses. Not reported in the structural preview when every target puts the task on a cluster. Confirmed twice per task type on Databricks CLI v1.30.0 with passing controls and verified cleanup.
