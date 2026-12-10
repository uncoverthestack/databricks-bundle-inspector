# Run Job values with a dotted job parameter name

`run_job_parameter_reference_with_dot` (#939). In `run_job_task.job_parameters`, `{{job.parameters.a.b}}` passes deploy, then the run fails with `Unexpected error while resolving references`, also when the calling job declares `a.b` (Free Edition, Databricks CLI v1.30.0, 2026-12-08, 2 runs). `control` uses `a_b`, which resolved.
