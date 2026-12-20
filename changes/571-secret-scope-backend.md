Added

- **A secret scope stored in Azure Key Vault says so on the bundle overview** ([#571](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/571)). Its box reads `secret scope · Azure Key Vault · 3 tasks`, and its details have a **Stored in** line with the vault's DNS name. Scopes stored in Databricks, and scopes outside the bundle, look as before. A `backend_type` the inspector has no name for is shown as written, in quotes, so an invalid value such as `"Azure Key Vault"` doesn't look like the valid `AZURE_KEYVAULT`.
