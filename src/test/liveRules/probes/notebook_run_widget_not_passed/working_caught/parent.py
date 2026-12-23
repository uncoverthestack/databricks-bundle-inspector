# Databricks notebook source
try:
    dbutils.notebook.run("./child", 600, {"y": "1"})
except Exception as e:
    print(e)
