SELECT IF(contains(:v, '{{'), raise_error(concat('PASSED_ON_AS_TEXT ', :v)), :v) AS v
