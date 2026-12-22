# Databricks notebook source
dbutils.jobs.taskValues.set(key="rows", value="3")
dbutils.jobs.taskValues.set(key="my-key", value="4")
dbutils.jobs.taskValues.set(key="list", value=["a"])
dbutils.jobs.taskValues.set(key="my-list", value=["a"])
