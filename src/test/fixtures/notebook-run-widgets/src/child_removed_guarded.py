# Databricks notebook source
dbutils.widgets.remove("x")
try:
    x = dbutils.widgets.get("x")
except Exception:
    x = "1"
