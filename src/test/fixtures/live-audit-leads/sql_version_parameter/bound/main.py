# Databricks notebook source
spark.sql("CREATE TABLE IF NOT EXISTS workspace.default.`__NAME__` USING DELTA AS SELECT 1 AS id")
# COMMAND ----------
# MAGIC %sql
# MAGIC SELECT * FROM workspace.default.`__NAME__` VERSION AS OF :v
