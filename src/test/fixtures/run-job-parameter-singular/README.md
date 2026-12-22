# Run Job values written `{{job.parameter.x}}`

`run_job_parameter_singular` (#790). The first four jobs are the broken variants of the live probe in `src/test/liveRules/probes/run_job_parameter_singular`: each deployed and failed at run time on Free Edition, Databricks CLI v1.30.0, 2026-12-07, two runs each, while `control` ran and the child received the resolved value.

`literal_braces` passes literal text (live, #790). `spaced_untested` stays quiet: the check claims only what was tested when it was written. `notebook_field_untested` fails at deploy and is `reference_singular_plural` (#902), not this check.
