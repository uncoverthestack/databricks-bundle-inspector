# Databricks notebook source
dbutils.widgets.removeAll()


def ensure_text_widget(name, default_value, label):
    if name not in dbutils.widgets.getAll():
        dbutils.widgets.text(name, default_value, label)


ensure_text_widget("catalog", "main", "01 Catalog")
ensure_text_widget("schema", "sales", "02 Schema")
catalog = dbutils.widgets.get("catalog")
schema = dbutils.widgets.get("schema")
