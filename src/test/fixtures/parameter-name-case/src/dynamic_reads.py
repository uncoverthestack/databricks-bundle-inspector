# Databricks notebook source
dbutils.widgets.text("CATALOG", "dev")
print(dbutils.widgets.get("CATALOG"))
print(dbutils.widgets.getAll())
