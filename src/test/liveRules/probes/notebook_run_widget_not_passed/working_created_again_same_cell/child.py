# Databricks notebook source
dbutils.widgets.remove("x")
dbutils.widgets.text("x", "again")
print(dbutils.widgets.get("x"))
