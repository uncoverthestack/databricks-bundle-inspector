# Databricks notebook source
from helper import save
save()
dbutils.jobs.taskValues.get(taskKey="count", key="rows")
