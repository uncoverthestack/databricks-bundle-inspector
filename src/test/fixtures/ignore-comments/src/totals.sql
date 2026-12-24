SELECT region, sum(amount) AS total
FROM sales
-- DABI-IGNORE  the warehouse alias sets it
WHERE region = :region
  AND day = :day
GROUP BY region
