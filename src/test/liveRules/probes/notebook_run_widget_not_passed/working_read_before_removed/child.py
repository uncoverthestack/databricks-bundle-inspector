# Databricks notebook source
assert dbutils.widgets.get("x") == "1"
dbutils.widgets.remove("x")
