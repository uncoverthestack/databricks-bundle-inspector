CREATE OR REFRESH MATERIALIZED VIEW one_region AS
SELECT * FROM samples.nyctaxi.trips WHERE region = '${region}';
