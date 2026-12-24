/* ${in_a_block_comment} */
CREATE OR REFRESH MATERIALIZED VIEW cleaned AS
SELECT regexp_replace(name, '(a+)', '${1}') AS name, '${pipelines.id}' AS pipeline, '${set_here}' AS here
FROM samples.nyctaxi.trips;
