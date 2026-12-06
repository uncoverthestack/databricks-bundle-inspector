# Databricks notebook source
# MAGIC %sql
# MAGIC CREATE WIDGET TEXT env DEFAULT "dev"
# COMMAND ----------
print(dbutils.widgets.get("env"))
