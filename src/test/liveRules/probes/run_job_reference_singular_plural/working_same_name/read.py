# Databricks notebook source
value = dbutils.widgets.get("rows")
assert value == "job", value
