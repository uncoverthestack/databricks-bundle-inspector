# Databricks notebook source
print(dbutils.widgets.get("env"))
# COMMAND ----------
# MAGIC %sql
# MAGIC CREATE WIDGET TEXT env DEFAULT "dev"
