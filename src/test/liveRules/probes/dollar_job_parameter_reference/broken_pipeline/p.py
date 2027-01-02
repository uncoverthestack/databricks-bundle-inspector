from pyspark import pipelines as dp
from pyspark.sql.functions import lit

value = spark.conf.get("run")


@dp.materialized_view(name="t")
def t():
    return spark.range(1).withColumn("run", lit(value))
