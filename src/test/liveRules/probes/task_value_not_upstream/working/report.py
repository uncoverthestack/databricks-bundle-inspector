# Databricks notebook source
print(dbutils.jobs.taskValues.get(taskKey="ingest", key="rows"))
