# Databricks notebook source
from mylib import make_client

client = make_client()
name = "needed"
client.widgets.text(name, "x")
needed = dbutils.widgets.get("needed")
