# Databricks notebook source
assert dbutils.jobs.taskValues.get(taskKey="by_notebook", key="rows") == 3
assert dbutils.jobs.taskValues.get(taskKey="by_jupyter", key="rows") == 3
assert dbutils.jobs.taskValues.get(taskKey="by_script", key="rows") == 3
assert dbutils.jobs.taskValues.get(taskKey="by_package", key="rows") == 3
assert dbutils.jobs.taskValues.get(taskKey="at_import", key="rows") == 3
assert dbutils.jobs.taskValues.get(taskKey="by_dbutils_class", key="rows") == 3
assert dbutils.widgets.get("rows") == "3"
