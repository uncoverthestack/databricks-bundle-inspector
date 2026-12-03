# Databricks notebook source
# Puts a notebook in the deploy folder, outside the bundle's files, as a notebook kept in
# the workspace by hand would be. Deleted with the deploy folder after the probe.
import base64
from databricks.sdk import WorkspaceClient
from databricks.sdk.service.workspace import ImportFormat, Language

root = dbutils.widgets.get("root")
source = '# Databricks notebook source\nenv_name = "probe"\n'
WorkspaceClient().workspace.import_(
    f"{root}/env_config",
    content=base64.b64encode(source.encode()).decode(),
    format=ImportFormat.SOURCE,
    language=Language.PYTHON,
    overwrite=True,
)
