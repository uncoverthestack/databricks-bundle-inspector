from databricks.sdk.runtime import dbutils


def region():
    return dbutils.widgets.get("region")
