Fixed

- **GitHub annotations are on the right file when the step has a `working-directory`** ([#1324](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1324)). `check --format github` named files from the folder it ran in, while GitHub reads them from the top of the repository, so the notes were on another file or on none. The other formats still name files from the folder you ran the command in.
