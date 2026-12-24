# Databricks notebook source
import pandas as pd

from helpers import clean
from ignored.settings import REGION
from lib import dates

# COMMAND ----------

print(clean(REGION), dates.today())
