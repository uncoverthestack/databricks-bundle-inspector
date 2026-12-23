# Databricks notebook source
print(dbutils.widgets.get("x"))
dbutils.widgets.remove("x")
