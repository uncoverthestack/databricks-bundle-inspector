CREATE OR REFRESH MATERIALIZED VIEW by_region AS
SELECT * FROM main.sales.regions WHERE region = :region;
