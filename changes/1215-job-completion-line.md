Added

- **The bundle overview draws a line to a job from each job it waits for** ([#1215](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1215)). A job that starts when other jobs finish (`job_completion`, in `trigger` or `triggers`) looked unrelated to them. The details name the other job under **Starts** and **Starts after**.
