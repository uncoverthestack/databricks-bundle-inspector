# Databricks notebook source
dbutils.widgets.remove("x")

# COMMAND ----------
dbutils.widgets.text("x", "again")

# COMMAND ----------
print(dbutils.widgets.get("x"))
