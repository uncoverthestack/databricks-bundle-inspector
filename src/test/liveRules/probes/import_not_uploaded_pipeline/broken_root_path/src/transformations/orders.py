from pyspark import pipelines as dp
from utilities.common import rows


@dp.materialized_view(name="`__NAME__`")
def orders():
    return spark.range(rows())
