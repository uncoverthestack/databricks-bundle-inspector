# Databricks notebook source
rest = [600, {"x": "1"}]
dbutils.notebook.run("./child", *rest)
