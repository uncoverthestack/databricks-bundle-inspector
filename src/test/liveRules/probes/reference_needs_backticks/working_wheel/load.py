# Databricks notebook source
dbutils.jobs.taskValues.set(key="rows", value="sentinel-7")
dbutils.jobs.taskValues.set(key="my-key", value="sentinel-9")
dbutils.jobs.taskValues.set(key="list", value=["a"])
dbutils.jobs.taskValues.set(key="my-list", value=["a"])
