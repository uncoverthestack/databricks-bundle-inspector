SET start_date = '2026-01-01';

CREATE OR REFRESH MATERIALIZED VIEW recent AS
SELECT * FROM samples.nyctaxi.trips WHERE day > '${start_date}';
