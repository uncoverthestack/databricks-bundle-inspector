# Databricks notebook source
dbutils.widgets.text("zone", "eu")
print(dbutils.widgets.get("zone"))
