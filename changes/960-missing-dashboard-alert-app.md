Fixed

- **Missing dashboard, alert and app files are flagged in the preview** ([#960](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/960)). A dashboard or alert `file_path`, or an app `source_code_path`, that does not exist now gets an error at its line, as `bundle validate` stops on it with a real target.
