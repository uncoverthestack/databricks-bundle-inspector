# Databricks notebook source
# load it
# MAGIC %run ./helper_dynamic

# COMMAND ----------

print(dbutils.widgets.get("w"))
