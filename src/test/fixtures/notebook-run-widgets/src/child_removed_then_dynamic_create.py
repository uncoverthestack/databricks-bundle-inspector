# Databricks notebook source
dbutils.widgets.remove("x")
for name in ["x"]:
    dbutils.widgets.text(name, "1")
print(dbutils.widgets.get("x"))
