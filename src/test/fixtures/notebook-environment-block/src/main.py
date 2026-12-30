# Databricks notebook source
# /// script
# [tool.databricks.environment]
# environment_version = "5"
# ///
# MAGIC %run ./setup

# COMMAND ----------

print(dbutils.widgets.get("env"))
