#!/usr/bin/env bash
# Provision one isolated Griha client directory and start its Quadlet unit.
# Usage: sudo deploy/provision-client.sh client001
set -euo pipefail
CLIENT="${1:?usage: provision-client.sh <client-id>}"
case "$CLIENT" in
  *[^a-zA-Z0-9_-]*) echo "invalid client id: $CLIENT" >&2; exit 2 ;;
esac
DATA_DIR="/var/lib/griha/clients/$CLIENT"
ENV_FILE="/etc/griha/$CLIENT.env"
mkdir -p "$DATA_DIR" /etc/griha
chown -R 10001:10001 "$DATA_DIR"
chmod 700 "$DATA_DIR"
if [ ! -f "$ENV_FILE" ]; then
  cp "$(dirname "$0")/griha-ai.env.example" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "created $ENV_FILE — fill secrets/config before starting"
fi
systemctl --user daemon-reload
systemctl --user enable --now "griha@$CLIENT"
echo "provisioned $CLIENT at $DATA_DIR"
