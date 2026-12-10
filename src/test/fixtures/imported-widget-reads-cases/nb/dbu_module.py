from pyspark.dbutils import DBUtils
from pyspark.sql import SparkSession

dbutils = DBUtils(SparkSession.builder.getOrCreate())


def get_env():
    return dbutils.widgets.get("env")
