import dlt

# spark.conf.get("in_a_comment")
note = 'spark.conf.get("in_text")'
region = spark.conf.get("has_default", "eu")
nothing = spark.conf.get("default_none", None)
pipeline_id = spark.conf.get("pipelines.id")
host = spark.conf.get("spark.databricks.workspaceUrl")
retries = spark.conf.get("fs.s3a.retries")

spark.conf.set("set_here", "x")
value = spark.conf.get("set_here")

try:
    handled = spark.conf.get("handled")
except Exception:
    handled = "x"

if region == "us":
    only_us = spark.conf.get("in_a_branch")


def not_called():
    return spark.conf.get("not_called")


def helper():
    return spark.conf.get("in_a_helper")


@dlt.table
def t():
    return spark.range(1).where(helper() == "x")
