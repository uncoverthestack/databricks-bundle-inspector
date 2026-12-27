# target-supplied (#1291)

What targets add to a job, read with no target picked. The bundle is never deployed: only the findings are tested, in `targetSupplied.test.ts`.

| Job | What the targets do | Finding |
|---|---|---|
| `ok_supplied` | dev and prod both add the parameter, environment, task and values it uses | none |
| `ok_order_supplied` | both add the missing `depends_on` | none |
| `half_supplied` | both pass `day`, neither passes `rows` | `widget_not_set` |
| `unrelated` | both only add a tag | `missing_file` |
| `only_in_prod` | only prod adds the parameter, dev adds a tag | `unknown_job_parameter` |
| `not_in_dev` | prod adds the parameter, dev leaves the job alone | `unknown_job_parameter` |
