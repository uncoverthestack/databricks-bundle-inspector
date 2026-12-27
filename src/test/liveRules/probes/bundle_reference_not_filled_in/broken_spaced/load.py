# Databricks notebook source
# Fails unless both were filled in, so a pass can't hide text passed on as written.
received = {name: dbutils.widgets.get(name) for name in ("region", "target")}
if received != {"region": "eu", "target": "probe"}:
    raise ValueError(f"NOT_FILLED_IN: {received}")
print(received)
