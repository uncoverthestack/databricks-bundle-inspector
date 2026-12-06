# Databricks notebook source
from py4j.protocol import Py4JJavaError
try:
    value = dbutils.widgets.get("env")
except Py4JJavaError:
    value = "dev"
print(value)
