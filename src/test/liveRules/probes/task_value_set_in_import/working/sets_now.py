from databricks.sdk.runtime import dbutils

dbutils.jobs.taskValues.set(key="rows", value=3)
