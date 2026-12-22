# Databricks notebook source
dbutils.notebook.run("./child", 600, {"x": "1"})
dbutils.notebook.run("./child", 600)
