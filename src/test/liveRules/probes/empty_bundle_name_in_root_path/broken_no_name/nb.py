# Databricks notebook source
path = dbutils.notebook.entry_point.getDbutils().notebook().getContext().notebookPath().get()
# The folder under this run's own one is the bundle's name, or the target's when there is no name.
if path.split("/__NAME__/", 1)[1].split("/")[0] == "probe":
    raise Exception("the folder has no bundle name in it")
