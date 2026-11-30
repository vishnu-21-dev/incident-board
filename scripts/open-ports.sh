#!/usr/bin/env bash
# Opens localhost ports for the app, Prometheus and Grafana running in minikube.
# deploy-local.sh calls this. Run it again whenever the links stop working:
# a port-forward is tied to one pod, so it ends when that pod is deleted or
# restarted (the app itself stays up, because the Service uses the other pod).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NS="incident-board"
PID_FILE="$ROOT/.port-forward.pids"
APP_PORT="${APP_PORT:-8080}"
PROM_PORT="${PROM_PORT:-9091}"
GRAFANA_PORT="${GRAFANA_PORT:-3002}"

# minikube's NodePort addresses are not reachable from Windows with the docker
# driver, so port-forward gives the same localhost URLs on every system.
if [ -f "$PID_FILE" ]; then
  while read -r pid; do
    kill "$pid" 2>/dev/null || true
  done <"$PID_FILE"
  rm -f "$PID_FILE"
fi

forward() {
  kubectl -n "$NS" port-forward "svc/$1" "$2:$3" >/dev/null 2>&1 &
  echo $! >>"$PID_FILE"
}
forward app "$APP_PORT" 3000
forward prometheus "$PROM_PORT" 9090
forward grafana "$GRAFANA_PORT" 3000

for _ in $(seq 1 20); do
  if curl -fs "http://localhost:$APP_PORT/ready" >/dev/null 2>&1; then break; fi
  sleep 1
done

GRAFANA_PASSWORD="$(kubectl -n "$NS" get secret grafana-secret -o jsonpath='{.data.admin-password}' | base64 -d)"

echo
echo "Incident Board is running in minikube."
echo "  App        http://localhost:$APP_PORT"
echo "  Prometheus http://localhost:$PROM_PORT"
echo "  Grafana    http://localhost:$GRAFANA_PORT   (user: admin, password: $GRAFANA_PASSWORD)"
echo "  Dashboard  http://localhost:$GRAFANA_PORT/d/incident-board"
echo
echo "Stop everything with: scripts/teardown-local.sh"
