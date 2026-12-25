from pyspark.dbutils import DBUtils
from pyspark.sql import SparkSession

dbutils = DBUtils(SparkSession.builder.getOrCreate())


def save():
    dbutils.jobs.taskValues.set(key="rows", value=3)
