# Databricks notebook source
# MAGIC %sql
# MAGIC SELECT :env
# COMMAND ----------
dbutils.widgets.text("env", "dev")
