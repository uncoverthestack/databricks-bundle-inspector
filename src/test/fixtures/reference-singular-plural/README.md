# References with a singular for a plural

`run_job_reference_singular_plural` and `reference_singular_plural` (#902). `passed_on` passes each mistake to another job, where deploy passes and the run fails. `in_task` has them in other task fields, where deploy fails. The live evidence is in the probes of the same names in `src/test/liveRules/probes`.

`correct` must stay quiet: the correct forms, a task value named `value`, text that is no reference, and `output.row` of a task that isn't a SQL task, which wasn't tested. `{{tasks.laod.value.rows}}` names no task in the job, so `unknown_task_reference` reports it, once.

In `replaced`, a job parameter has the same name as the value: in a Run Job task it replaces the mistake, so only the value under another name is reported. In a notebook task deploy rejects it anyway.
