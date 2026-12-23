# Databricks notebook source
if spark is None:
    dbutils.widgets.remove("x")
print(dbutils.widgets.get("x"))
