# Databricks notebook source
from helper import save
save()
dbutils.jobs.taskValues.set(key="rows", value=[1, 2])
