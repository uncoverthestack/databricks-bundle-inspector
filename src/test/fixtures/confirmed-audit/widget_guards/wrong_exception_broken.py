# Databricks notebook source
try:
    value = dbutils.widgets.get("env")
except ValueError:
    value = "dev"
