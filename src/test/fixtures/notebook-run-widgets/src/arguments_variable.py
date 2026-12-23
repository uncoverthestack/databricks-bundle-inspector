# Databricks notebook source
arguments = {"y": "1"}
dbutils.notebook.run("./child", 600, arguments)
