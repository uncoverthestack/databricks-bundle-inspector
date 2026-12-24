SELECT CASE WHEN contains('{{run_date}}', 'run_date') THEN raise_error('the query ran on the placeholder itself') ELSE 'filled in' END AS answer
