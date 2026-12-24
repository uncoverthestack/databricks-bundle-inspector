CREATE OR REFRESH MATERIALIZED VIEW copied AS
SELECT * FROM ${var.catalog}.sales.orders;
