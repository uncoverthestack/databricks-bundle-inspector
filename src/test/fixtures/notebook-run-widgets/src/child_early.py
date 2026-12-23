# Databricks notebook source
print(dbutils.widgets.get("x"))
dbutils.widgets.text("x", "1")
