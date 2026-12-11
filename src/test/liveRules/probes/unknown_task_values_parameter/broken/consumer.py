# Databricks notebook source
value = dbutils.widgets.get("upstream")
print("UPSTREAM", value)
assert value, "empty"
