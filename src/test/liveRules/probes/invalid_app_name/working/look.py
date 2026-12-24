# Databricks notebook source
# The control: the resource is there under the name the bundle gave it.
name = dbutils.widgets.get("name")
from databricks.sdk import WorkspaceClient

assert WorkspaceClient().apps.get(name).name == name
