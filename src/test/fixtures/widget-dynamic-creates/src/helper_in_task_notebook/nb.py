# Databricks notebook source
def add_widget(widget_name, value):
    dbutils.widgets.dropdown(name=widget_name, defaultValue=value, choices=[value])


add_widget("env", "dev")
env = dbutils.widgets.get("env")
