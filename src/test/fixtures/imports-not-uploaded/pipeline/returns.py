from pyspark import pipelines as dp
from common import rows


@dp.materialized_view()
def returns():
    return spark.range(rows())
