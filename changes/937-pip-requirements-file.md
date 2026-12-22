Added

- **A notebook that installs a requirements file that isn't there is flagged** ([#937](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/937)). `%pip install -r ./requirements.txt` deploys, then the run fails when the file is missing or its letter case differs. The path is read from the notebook's folder. A file that exists but that deploy leaves out, for example because of `.gitignore`, gets the usual warning on the `%pip` line. When a build or other code may create the file, it is listed as not checked, with the reason, instead of as an error.
