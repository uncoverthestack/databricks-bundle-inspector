# Databricks notebook source
dbutils.widgets.remove("x")

# COMMAND ----------

print(dbutils.widgets.get("x"))
