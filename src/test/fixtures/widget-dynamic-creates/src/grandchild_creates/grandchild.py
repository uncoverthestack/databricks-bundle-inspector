# Databricks notebook source
for w in ["region"]:
    dbutils.widgets.text(w, "eu")
