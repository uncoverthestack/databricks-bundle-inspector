# Databricks notebook source
dbutils.widgets.remove("x")
print(dbutils.widgets.get("x"))
