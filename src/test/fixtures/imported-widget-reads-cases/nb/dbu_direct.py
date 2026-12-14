from pyspark.dbutils import DBUtils


def get_env(spark):
    return DBUtils(spark).widgets.get("env")
