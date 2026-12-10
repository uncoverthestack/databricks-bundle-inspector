from pyspark.dbutils import DBUtils


def get_env():
    return dbutils.widgets.get("env")
