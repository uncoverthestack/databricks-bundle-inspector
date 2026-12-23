# Databricks notebook source
dbutils.widgets.removeAll()

# COMMAND ----------

print(dbutils.widgets.get("x"))
