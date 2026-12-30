# Databricks notebook source
try:
    rows = dbutils.jobs.taskValues.get(taskKey="ingest", key="rows")
except ValueError:
    rows = 0
