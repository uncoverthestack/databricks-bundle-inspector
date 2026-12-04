# Databricks notebook source
for widget_name in ["catalog", "schema"]:
    dbutils.widgets.text(widget_name, "")
catalog = dbutils.widgets.get("catalog")
