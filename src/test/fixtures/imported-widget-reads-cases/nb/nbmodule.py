# Databricks notebook source
from databricks.sdk.runtime import dbutils
x = dbutils.widgets.get("env")
