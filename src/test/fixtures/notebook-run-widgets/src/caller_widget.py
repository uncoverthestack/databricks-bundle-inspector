# Databricks notebook source
dbutils.widgets.text("x", "1")
dbutils.notebook.run("./child", 600, {"y": "1"})
