# Databricks notebook source
table = dbutils.widgets.get("table")
spark.sql(f"CREATE OR REPLACE TABLE {table} (id BIGINT, message STRING) TBLPROPERTIES (delta.enableChangeDataFeed = true)")
spark.sql(f"INSERT INTO {table} VALUES (1, 'The site is down, please help now')")
