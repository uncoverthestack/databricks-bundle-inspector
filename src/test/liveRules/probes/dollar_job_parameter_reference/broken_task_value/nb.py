# Databricks notebook source
run = dbutils.widgets.get("run")
item = dbutils.widgets.get("item")
assert run and "{" not in run, run
assert item in ("a", "b"), item
