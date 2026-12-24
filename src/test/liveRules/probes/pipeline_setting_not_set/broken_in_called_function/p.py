from pyspark import pipelines as dp
from pyspark.sql.functions import lit


def key():
    return spark.conf.get("probe_key")


@dp.materialized_view(name="`__NAME__`")
def t():
    return spark.range(1).withColumn("v", lit(key()))
