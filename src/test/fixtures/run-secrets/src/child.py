# Databricks notebook source
# MAGIC %run ./grandchild

# COMMAND ----------

dbutils.secrets.get("sensitive", "key")
dbutils.secrets.get("shared", "key")
scope = spark.conf.get("secret.scope")
dbutils.secrets.get(scope, "key")
