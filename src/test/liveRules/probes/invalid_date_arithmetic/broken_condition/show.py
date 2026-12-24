# Databricks notebook source
for name, value in dbutils.widgets.getAll().items():
    if "{{" in value:
        raise ValueError(f"PASSED_ON_AS_TEXT {name}: {value}")
    print(name, value)
