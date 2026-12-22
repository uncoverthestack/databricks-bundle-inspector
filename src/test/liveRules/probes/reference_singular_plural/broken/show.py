# Databricks notebook source
# Fails unless the reference was resolved, so a pass can't hide text passed on as written.
v = dbutils.widgets.get("v")
if "{{" in v or v in ("", "child-default"):
    raise ValueError(f"received v={v!r}")
print(f"received v={v!r}")
