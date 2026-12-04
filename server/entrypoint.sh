#!/bin/sh
# Fly.io mounts the data volume owned by root; the server runs as the unprivileged "node" user and
# must be able to write the voice consent record and crash reports there.
set -e
mkdir -p "${DATA_DIR:-/data}"
chown -R node:node "${DATA_DIR:-/data}"
exec su-exec node "$@"
