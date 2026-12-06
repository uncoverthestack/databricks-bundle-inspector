# SQL placeholder forms (issue 831)

One task per `form_*` case in `scripts/stress-sql-parameters.cases.json`, each with its query
in `src/`. What Databricks did with each is recorded there.

Refresh the recorded CLI output with `npm run fixtures:update:validated-bundle -- --fixture
src/test/fixtures/sql-placeholder-forms`.

`reference_as_name` is not a sweep case: a job parameter reference written straight in the
file, which Databricks never fills (see the reserved names notes in the SQL preview).
