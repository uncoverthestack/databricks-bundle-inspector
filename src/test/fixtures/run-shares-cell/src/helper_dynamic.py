# Databricks notebook source
dbutils.widgets.text("w", "a")
for name in ["other"]:
    dbutils.widgets.text(name, "1")
