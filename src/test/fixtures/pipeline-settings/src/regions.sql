-- Reads ${not_a_read} only in this comment.
CREATE OR REFRESH MATERIALIZED VIEW eu_orders AS
SELECT * FROM orders WHERE region = '${region}';

CREATE OR REFRESH MATERIALIZED VIEW copied AS
SELECT * FROM ${source_schema}.${source_table} WHERE region <> '${region}';
