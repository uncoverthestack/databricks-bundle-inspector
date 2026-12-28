-- Databricks notebook source
-- MAGIC %md
-- MAGIC Reads :nothing_here
-- COMMAND ----------
CREATE OR REFRESH MATERIALIZED VIEW from_notebook AS
SELECT * FROM main.sales.regions WHERE region = :region;
