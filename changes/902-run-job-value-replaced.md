Fixed

- **A wrong `{{...}}` reference in a Run Job task is no longer reported when a job parameter replaces it** ([#902](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/902)). When the job has a parameter with the same name as the value in `job_parameters`, that parameter is used instead and the run passes.
