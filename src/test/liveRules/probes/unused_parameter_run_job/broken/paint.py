# Databricks notebook source
# The run succeeds only if the caller's value was ignored.
color = dbutils.widgets.get("color")
assert color == "blue", f"color is {color}"
