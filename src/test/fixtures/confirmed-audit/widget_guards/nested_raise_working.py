# Databricks notebook source
try:
    value = dbutils.widgets.get("env")
except Exception:
    value = "dev"
print(value)
