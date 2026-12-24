Added

- **Mistakes in date arithmetic are found before a deploy** ([#1216](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1216)). `{{(job.start_time - 1.day).iso_date}}` is yesterday, but `{{job.start_time - 1.day.iso_date}}`, without the parentheses, reaches the notebook as that text, and the run still succeeds. That is a warning now, with the form that works. Forms that make deploy fail, such as `1day` or `1.quarter`, are errors.
