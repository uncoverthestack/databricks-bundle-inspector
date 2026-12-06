# Databricks notebook source
from pyspark.errors import AnalysisException
try:
    value = dbutils.widgets.get("env")
except AnalysisException:
    value = "dev"
print(value)
