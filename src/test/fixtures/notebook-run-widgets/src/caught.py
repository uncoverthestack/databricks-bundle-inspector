# Databricks notebook source
try:
    dbutils.notebook.run("./child", 600)
except Exception as error:
    print(error)
