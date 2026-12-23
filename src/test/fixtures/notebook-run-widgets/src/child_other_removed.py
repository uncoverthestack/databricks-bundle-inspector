# Databricks notebook source
dbutils.widgets.remove("y")
print(dbutils.widgets.get("x"))
