Fixed

- **CLI prints clean paths outside the working folder and keeps broken YAML file and line numbers** ([#852](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/852)): checking a bundle outside the current working folder prints a full path instead of `../../../../../../...`, and `cli_diagnostic` YAML load errors keep the file path and line number from `failed to load <file>: yaml: line N:` messages.
