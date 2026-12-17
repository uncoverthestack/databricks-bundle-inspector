Added

- **The inspector flags wheel artifacts that need a build command in a project with only `pyproject.toml`** ([#714](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/714)). Databricks defaults to `python setup.py bdist_wheel` when an artifact has neither a build command nor prebuilt files. Add a command such as `uv build --wheel` to build the wheel at deploy time.
