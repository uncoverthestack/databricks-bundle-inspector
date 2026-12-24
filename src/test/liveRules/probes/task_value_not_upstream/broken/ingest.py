# Databricks notebook source
import time

time.sleep(60)
dbutils.jobs.taskValues.set(key="rows", value=5)
