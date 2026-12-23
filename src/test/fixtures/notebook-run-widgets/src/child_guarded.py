# Databricks notebook source
try:
    x = dbutils.widgets.get("x")
except Exception:
    x = "1"
