# Databricks notebook source
dbutils.widgets.text("other", "x")
needed = dbutils.widgets.get("needed")
