# Databricks notebook source
dbutils.widgets.removeAll()
dbutils.widgets.text("x", "again")
print(dbutils.widgets.get("x"))
