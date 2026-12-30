# Databricks notebook source
dbutils.widgets.text("volume", "")
print(dbutils.widgets.get("volume"))
