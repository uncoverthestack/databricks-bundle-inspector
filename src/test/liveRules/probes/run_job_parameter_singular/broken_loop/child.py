# Databricks notebook source
# Fails unless the caller resolved its parameter, so a pass cannot hide a literal or empty value.
env = dbutils.widgets.get("env")
if env not in ("parent-sentinel", "run-parent-sentinel"):
    raise ValueError(f"child received env={env!r}")
print(f"child received env={env!r}")
