# Databricks notebook source
dbutils.widgets.removeAll()

# COMMAND ----------

existing_widgets = dbutils.widgets.getAll()


def ensure_text_widget(name, default_value, label):
    if name not in existing_widgets:
        dbutils.widgets.text(name, default_value, label)


ensure_text_widget("catalog", "main", "01 Catalog")
ensure_text_widget("schema", "sales", "02 Schema")

# COMMAND ----------

print(dbutils.widgets.get("catalog"), dbutils.widgets.get("schema"))
print(dbutils.widgets.get("needed"))
