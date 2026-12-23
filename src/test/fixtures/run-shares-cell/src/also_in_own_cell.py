# Databricks notebook source
# MAGIC %run ./helper

# COMMAND ----------

x = 1
# MAGIC %run ./helper

# COMMAND ----------

print(dbutils.widgets.get("w"))
