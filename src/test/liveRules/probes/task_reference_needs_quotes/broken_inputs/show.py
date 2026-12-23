# Databricks notebook source
v = dbutils.widgets.get("v")
if "{{" in v or v == "child-default":
    raise ValueError("PASSED_ON_AS_TEXT " + v)
print(v)
