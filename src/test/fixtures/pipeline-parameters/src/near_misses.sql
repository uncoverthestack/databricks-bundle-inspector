-- :comment
CREATE OR REFRESH STREAMING TABLE near_misses (payload STRUCT<id:INT, date:STRING, timestamp:TIMESTAMP>) AS
SELECT raw:owner, raw:store.city, amount::int, ':text' AS label, from_json(body, 'id:INT, date:STRING') AS parsed
FROM STREAM read_files('s3://bucket/a:b');
