# Databricks notebook source
import time

time.sleep(150)
print(dbutils.jobs.taskValues.get(taskKey="ingest", key="rows"))
