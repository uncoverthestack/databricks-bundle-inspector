Fixed

- **An empty `sync.paths: []` gets a warning** ([#1405](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1405)). It stops `bundle deploy` from uploading any file, so the job fails with "Unable to access the notebook". The inspector read it as if it weren't there.
