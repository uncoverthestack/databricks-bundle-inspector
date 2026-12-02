# Databricks notebook source
# Says which cluster setting Databricks kept (#752): the task's own cluster, or a fixed size.
from databricks.sdk import WorkspaceClient

check = dbutils.widgets.get("check")
if check == "own":
    ran_on = spark.conf.get("spark.probe.cluster", "?")
    if ran_on != "own":
        raise RuntimeError(f"CLUSTER_SETTING_DROPPED: the task ran on cluster {ran_on}, not its own")
if check == "fixed":
    cluster = WorkspaceClient().clusters.get(spark.conf.get("spark.databricks.clusterUsageTags.clusterId"))
    if cluster.autoscale is not None or cluster.num_workers != 1:
        raise RuntimeError(f"CLUSTER_SETTING_DROPPED: num_workers {cluster.num_workers}, autoscale {cluster.autoscale}")
print("kept as written:", check)
