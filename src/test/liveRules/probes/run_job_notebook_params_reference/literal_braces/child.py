# Databricks notebook source
# Fails unless the caller's value arrived, so a pass cannot hide a default or literal text.
env = dbutils.widgets.get("env")
if env != "prod":
    raise ValueError(f"child received env={env!r}")
