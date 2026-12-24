# Databricks notebook source
table = dbutils.widgets.get("table")
assert spark.table(table).count() == 1, f"nothing in {table}"
