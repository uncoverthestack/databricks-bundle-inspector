# Databricks notebook source
dbutils.widgets.text("CATALOG", "dev")
value = dbutils.widgets.get("CATALOG")
# The task passes "prod" under some spelling; "dev" means the widget kept its default.
if value != "prod":
    raise ValueError(f"WIDGET_KEPT_DEFAULT: CATALOG is {value}")
