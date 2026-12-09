from databricks.sdk.runtime import dbutils


def current_env() -> str:
    return dbutils.widgets.get("env")
