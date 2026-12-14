from databricks.sdk.runtime import dbutils
def current_env():
    return dbutils.widgets.getArgument("env")
