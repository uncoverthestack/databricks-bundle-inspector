# Databricks notebook source
# MAGIC %sql
# MAGIC BEGIN
# MAGIC   IF 1 = 2 THEN SELECT 1;
# MAGIC   ELSEIF :flag = 'yes' THEN SELECT 2;
# MAGIC   ELSE SELECT 3;
# MAGIC   END IF;
# MAGIC END;
