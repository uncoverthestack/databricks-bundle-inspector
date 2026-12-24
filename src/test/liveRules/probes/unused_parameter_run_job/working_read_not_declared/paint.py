# Databricks notebook source
assert dbutils.widgets.get("color") == "blue"
assert dbutils.widgets.get("size") == "xl"
