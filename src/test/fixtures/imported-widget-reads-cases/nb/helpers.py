from databricks.sdk.runtime import dbutils

def f(name):
    return dbutils.widgets.get(name)
