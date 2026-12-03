# Databricks notebook source
for widget_name in ["region", "env"]:
    dbutils.widgets.text(widget_name, "x")

# COMMAND ----------

print(dbutils.widgets.get("region"), dbutils.widgets.get("env"))
