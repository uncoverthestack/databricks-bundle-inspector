# Databricks notebook source
print(dbutils.jobs.taskValues.get(taskKey="load", key="rows"))
