from pyspark import pipelines as dp
from pyspark.sql.functions import lit

value = spark.conf.get("probe_key", "x")


@dp.materialized_view(name="`__NAME__`")
def t():
    return spark.range(1).withColumn("v", lit(value))
