# Databricks notebook source
key = "x"
dbutils.notebook.run("./child", 600, {key: "1"})
