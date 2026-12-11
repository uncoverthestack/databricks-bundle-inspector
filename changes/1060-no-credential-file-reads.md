Security
- The extension no longer opens your Databricks config file (`~/.databrickscfg`), which holds tokens and secrets. To offer a sign-in it asks the Databricks CLI which profiles there are, and while the sign-in terminal is open it only checks when that file last changed, for up to 10 minutes, instead of watching your home folder. Sign-in offers the same names as before (#1060).
