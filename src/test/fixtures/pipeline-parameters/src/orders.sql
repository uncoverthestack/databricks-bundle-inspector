CREATE OR REFRESH MATERIALIZED VIEW orders AS
SELECT * FROM IDENTIFIER(:catalog || '.sales.orders')
WHERE order_date >= :start_date AND region = :region;
