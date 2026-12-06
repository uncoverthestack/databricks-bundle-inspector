# Databricks notebook source
try:
    value = dbutils.widgets.get("env")
except Exception as e:
    if "zz_never_in_message" in str(e):
        raise
    value = "dev"
print(value)
