# Databricks notebook source
try:
    value = dbutils.widgets.get("env")
except Exception:
    if True:
        raise
