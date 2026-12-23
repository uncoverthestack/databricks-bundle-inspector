# Databricks notebook source
x = 1
# MAGIC %run ./helper

# COMMAND ----------

print(dbutils.widgets.get("w"))
