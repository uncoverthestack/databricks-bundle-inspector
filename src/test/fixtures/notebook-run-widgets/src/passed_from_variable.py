# Databricks notebook source
value = "1"
dbutils.notebook.run("./child", 600, {"x": value})
