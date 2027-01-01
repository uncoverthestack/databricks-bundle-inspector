Fixed

- **A missing dbt folder or requirements file under `${workspace.file_path}` now gets a warning when you pick a target** ([#1520](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1520)). `bundle validate` and deploy pass with a wrong `project_directory: ${workspace.file_path}/dbt`, or with `-r ${workspace.file_path}/requirements.txt` in a job's environment, and the run then fails.
