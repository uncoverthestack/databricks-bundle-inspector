# References with a singular for a plural

`run_job_reference_singular_plural` and `reference_singular_plural` (#902). `passed_on` passes each mistake to another job, where deploy passes and the run fails. `in_task` has them in other task fields, where deploy fails. The live evidence is in the probes of the same names in `src/test/liveRules/probes`.

`correct` must stay quiet: the correct forms, a task value named `value`, text that is no reference, and `output.row` of a task that isn't a SQL task, which wasn't tested. `{{tasks.laod.value.rows}}` names no task in the job, so `unknown_task_reference` reports it, once.
