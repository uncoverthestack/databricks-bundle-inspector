-- passed, part of a longer string: the added quotes break it
SELECT * FROM t WHERE name LIKE '%{{run_date}}%'
