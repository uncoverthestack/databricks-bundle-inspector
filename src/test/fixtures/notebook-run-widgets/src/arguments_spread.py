# Databricks notebook source
more = {"x": "1"}
dbutils.notebook.run("./child", 600, {"y": "1", **more})
