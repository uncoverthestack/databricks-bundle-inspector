from pyspark import pipelines as dp
from common import rows


@dp.materialized_view(name="`__NAME__`")
def orders():
    return spark.range(rows())
