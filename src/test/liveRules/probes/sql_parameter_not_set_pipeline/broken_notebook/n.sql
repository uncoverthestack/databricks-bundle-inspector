-- Databricks notebook source
-- The update also fails when v is anything but eu, so a pass means the value arrived.
CREATE OR REFRESH MATERIALIZED VIEW `__NAME__` (CONSTRAINT arrived EXPECT (v = 'eu') ON VIOLATION FAIL UPDATE) AS
SELECT :region AS v;
