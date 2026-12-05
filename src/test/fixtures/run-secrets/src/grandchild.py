# Databricks notebook source
# MAGIC %run ./parent

# COMMAND ----------

dbutils.secrets.get("deep", "key")
