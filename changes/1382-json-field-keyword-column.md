Fixed

- **A JSON field of a column called `location` or `date` is no longer read as a parameter** ([#1382](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1382)). `SELECT e.location:city` gave a warning that the task doesn't pass `city`. The same goes for `comment`, `options` and `timestamp`, and for any keyword after a dot. `LOCATION :path` is still a parameter.
