from databricks.sdk.runtime import dbutils


def save():
    dbutils.jobs.taskValues.set(key="rows", value=3)
