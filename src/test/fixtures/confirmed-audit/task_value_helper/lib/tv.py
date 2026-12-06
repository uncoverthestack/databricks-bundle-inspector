def publish(dbutils, key, value):
    dbutils.jobs.taskValues.set(key=key, value=value)
