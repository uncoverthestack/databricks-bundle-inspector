# Databricks notebook source
# MAGIC %pip install --quiet --requirement ../requirements.txt

# COMMAND ----------

import humanize
assert humanize.__version__ == "4.9.0", humanize.__version__
