# Databricks notebook source
spec = ("region", "eu")
dbutils.widgets.text(*spec)
region = dbutils.widgets.get("region")
