Fixed

- **Remaining audit leads** ([#871](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/871)): `%run` children inherit caller widgets and task parameters; upload checks follow the CLI's directory pruning and nested ignore patterns and catch ignored `-r` requirements files; SQL markers after `ELSEIF` and `VERSION AS OF` are recognized; quoted task-value references still check the value key.

Added

- **Condition references and job settings**: report unknown `result_state` / `error_code` task references, bare hyphenated condition references, multiple trigger types silently reduced to one, and task environments on explicitly configured classic runtimes below 19. Newer and unknown compute is left alone because classic Environments mode can support task environments.
