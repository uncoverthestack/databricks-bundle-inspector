import dlt
from helpers import defaults

defaults.apply(spark)


@dlt.table
def t():
    return spark.read.table(spark.conf.get("from_module"))
