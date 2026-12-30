Fixed

- **With a target, an undefined variable no longer makes files look missing** ([#1415](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1415)). When a job or pipeline was only defined under `targets:`, in a file in a subfolder, every notebook, script, wheel and pipeline source it uses got "File not found" too, though the files were there.
