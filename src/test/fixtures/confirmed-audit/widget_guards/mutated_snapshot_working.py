# Databricks notebook source
dbutils.widgets.text("env", "dev")
widgets = dbutils.widgets.getAll()
if "env" in widgets:
    print(dbutils.widgets.get("env"))
