# Databricks notebook source
from lib.tv import publish

publish(dbutils, "row_count", 5)
