# Databricks notebook source
widgets = dbutils.widgets.getAll()
widgets["env"] = "dev"
if "env" in widgets:
    print(dbutils.widgets.get("env"))
