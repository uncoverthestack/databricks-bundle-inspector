# Databricks notebook source
# The control: the resource is there under the name the bundle gave it.
name = dbutils.widgets.get("name")
spark.sql(f"DESCRIBE SCHEMA workspace.`{name}`").collect()
