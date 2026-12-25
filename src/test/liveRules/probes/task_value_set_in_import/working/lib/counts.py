from databricks.sdk.runtime import *


def save():
    dbutils.jobs.taskValues.set(key="rows", value=3)
