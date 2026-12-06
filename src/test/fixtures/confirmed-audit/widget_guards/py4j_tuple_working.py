# Databricks notebook source
from py4j.protocol import Py4JJavaError
from pyspark.errors import AnalysisException
try:
    value = dbutils.widgets.get("env")
except (Py4JJavaError, AnalysisException):
    value = "dev"
print(value)
