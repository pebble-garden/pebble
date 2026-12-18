#!/usr/bin/env bash
# Patroni's post_bootstrap: runs once, on the machine that creates the cluster, with a
# connection URL for the superuser. The API's migrations create everything inside the database.
set -euo pipefail

psql "$1" --no-psqlrc --quiet --set ON_ERROR_STOP=1 --command 'create database pebble'
