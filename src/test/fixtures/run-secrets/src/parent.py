# Databricks notebook source
# MAGIC %run ./child

# COMMAND ----------

dbutils.secrets.get("direct", "key")
dbutils.secrets.get("shared", "key")
dbutils.notebook.run("./separate", 60)
