-- The update fails when v is empty text, which is what an unset setting becomes.
SET probe_key = 'from_set';

CREATE OR REFRESH MATERIALIZED VIEW `__NAME__` (CONSTRAINT not_empty EXPECT (v <> '') ON VIOLATION FAIL UPDATE) AS
SELECT '${probe_key}' AS v;
