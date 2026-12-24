from pyspark import pipelines as dp

schema = spark.conf.get("source_schema")


def source():
    return spark.conf.get("source_table")


@dp.table
def orders():
    return spark.read.table(f"{schema}.{source()}")
