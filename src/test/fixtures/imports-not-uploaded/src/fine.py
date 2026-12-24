# Databricks notebook source
import secrets

import kept.tools
import lib.names
import shared_only

try:
    import helpers
except ImportError:
    helpers = None

print(secrets.token_hex(2), kept.tools.NAME, lib.names.NAME, shared_only.NAME)
