Added

- **A schedule Databricks refuses gets an error** ([#1432](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1432)). `bundle validate` passes the usual 5-part cron, such as `0 8 * * *`, then `bundle deploy` refuses it: Databricks needs the seconds first, and a `?` for the day of month or the day of week. The finding gives the same times as Databricks takes them, `0 0 8 * * ?`, when there is one way to write them ([#1438](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1438)). It checks a job's `schedule` and `triggers`, and an alert's schedule.
