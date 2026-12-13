Fixed

- **A bundle with no findings no longer shows errors on the job graph** ([#1066](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1066)). When the inspector found nothing, task boxes, search, the Tasks panel, the Issues list and a task's details fell back to a simple recount of files, libraries and variables, and called each one an error. A wheel built at deploy time, such as `./dist/*.whl`, could turn a box red on a clean bundle. They now all show the inspector's findings, and nothing when there are none.
