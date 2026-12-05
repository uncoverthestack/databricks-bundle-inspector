Secret reads in notebooks pulled in with `%run` (issue 605). `parent` runs `child`, which runs
`grandchild`, which runs `parent` again. `separate` is started with `dbutils.notebook.run`, a
run of its own, so its read isn't the task's.

`validated-bundle.json` is recorded with `scripts/update-validated-bundle-fixture.mjs`.
