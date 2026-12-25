from databricks.sdk.runtime import dbutils


def save():
    dbutils.jobs.taskValues.set(key="row_count", value=3)
