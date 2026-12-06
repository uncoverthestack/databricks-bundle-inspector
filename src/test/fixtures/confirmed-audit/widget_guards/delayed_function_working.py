# Databricks notebook source
dbutils.widgets.text("env", "dev")
if "env" in dbutils.widgets.getAll():
    def load():
        return dbutils.widgets.get("env")
    print(load())
