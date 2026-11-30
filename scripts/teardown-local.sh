#!/usr/bin/env bash
# Removes Incident Board from minikube (deletes the whole namespace, including
# the database volume and secrets). Add --stop-minikube to also stop the cluster.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PID_FILE="$ROOT/.port-forward.pids"
NS="incident-board"

if [ -f "$PID_FILE" ]; then
  while read -r pid; do
    kill "$pid" 2>/dev/null || true
  done <"$PID_FILE"
  rm -f "$PID_FILE"
  echo "stopped background port-forwards"
fi

kubectl delete namespace "$NS" --ignore-not-found --wait=true

if [ "${1:-}" = "--stop-minikube" ]; then
  minikube stop
fi
echo "Done."
