from pyspark import pipelines as dp
from utilities.counts import rows


@dp.materialized_view()
def daily():
    return spark.range(rows())
