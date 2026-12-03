// Databricks notebook source
val names = Seq("region")
names.foreach(n => dbutils.widgets.text(n, "eu"))
val region = dbutils.widgets.get("region")
