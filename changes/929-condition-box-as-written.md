Fixed

- **If/else boxes show the op as written and set operands apart** ([#929](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/929)). An op like `" EQUAL_TO "` no longer shows as `==`, and an operand with spaces or an operator is quoted, so `"a == b" == c` and `a == "b == c"` look different.
