Changed

- **The note on a file with several resources says what was found** ([#1309](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1309)). `evidence.volume.yml` with two or more volumes now reads "You have defined more than one volume in this file. Define a single volume in a file with the .volume.yml extension." Before, only the second sentence was shown. A file that holds another type of resource, such as a job in a `.pipeline.yml` file, says that instead.
