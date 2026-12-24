# Databricks notebook source
if dbutils.widgets.get("env") != "1":
    raise Exception("the later default was used")
