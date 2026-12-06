Fixed

- **SQL table parameter check catches `INSERT INTO {{tbl}}` and `MERGE INTO {{tbl}}`** ([#853](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/853)): `sql_parameter_as_name` now warns on `INSERT INTO {{tbl}}`, `INSERT INTO TABLE {{tbl}}`, and `MERGE INTO {{tbl}}`, where Databricks fails at run time unless you wrap the parameter in `IDENTIFIER({{tbl}})`.
