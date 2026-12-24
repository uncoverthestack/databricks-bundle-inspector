Changed

- **The status bar counts every resource in the bundle, not only tasks** ([#1192](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1192)). A clean check now reads `Bundle: no problems · 19 resources`, and pointing at it lists what they are, jobs first: `Checked 19 resources: 12 jobs (188 tasks), 2 pipelines, 5 schemas. 90 local files.` Before, it showed only the number of tasks, and schemas, dashboards, apps and other types weren't counted at all. The sidebar's Problems row changes to match (`none found · 19 resources, 90 files`).
