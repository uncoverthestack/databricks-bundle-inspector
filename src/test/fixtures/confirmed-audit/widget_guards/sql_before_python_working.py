# Databricks notebook source
dbutils.widgets.text("env", "dev")
# COMMAND ----------
# MAGIC %sql
# MAGIC SELECT :env
