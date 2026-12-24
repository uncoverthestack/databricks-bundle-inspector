# Databricks notebook source
color = dbutils.widgets.get("color")
assert color == "red", f"color is {color}"
