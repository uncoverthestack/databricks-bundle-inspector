from pyspark import pipelines as dp

schema = spark.conf.get("source_schema")


@dp.table
def orders():
    source = spark.conf.get("source_table")
    return spark.read.table(f"{schema}.{source}")
