# Databricks notebook source
print(dbutils.jobs.taskValues.get(taskKey="ingets", key="rows"))
