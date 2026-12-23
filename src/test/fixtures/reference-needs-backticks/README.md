# Hyphenated names without backticks

`reference_needs_backticks` and `task_reference_needs_quotes` (#1124). In `passed_as_text` each reference has a hyphenated name without backticks: deploy passes and the task gets the text itself. In `refused` the same mistake is in a condition or a loop's inputs, where deploy fails. The live evidence is in the probes of the same names in `src/test/liveRules/probes`.

`correct` must stay quiet: the same references with backticks, a hyphen in the text around a reference, and text that is no reference. So must `replaced`, where a job parameter of the same name replaces the task's value.

In `missing_task` the references name a task that isn't in the job. With a hyphenated value key and no backticks that is text, so only `reference_needs_backticks` reports it.
