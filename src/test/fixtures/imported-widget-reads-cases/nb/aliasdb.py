from databricks.sdk.runtime import dbutils as du
def current_env():
    return du.widgets.get("env")
