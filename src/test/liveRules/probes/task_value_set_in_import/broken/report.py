# Databricks notebook source
print(dbutils.jobs.taskValues.get(taskKey="by_notebook", key="rows"))
