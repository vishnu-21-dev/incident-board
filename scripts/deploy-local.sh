#!/usr/bin/env bash
# Deploys Incident Board (app + MySQL + Prometheus + Grafana) to a local
# minikube cluster. Works in Git Bash on Windows and on Linux.
#
# Usage: scripts/deploy-local.sh
# Ports used on your machine (override with env vars):
#   APP_PORT=8080  PROM_PORT=9091  GRAFANA_PORT=3002
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

NS="incident-board"
IMAGE="incident-board:local"
APP_PORT="${APP_PORT:-8080}"
PROM_PORT="${PROM_PORT:-9091}"
GRAFANA_PORT="${GRAFANA_PORT:-3002}"

for tool in docker kubectl minikube; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing tool: $tool"; exit 1; }
done
docker info >/dev/null 2>&1 || { echo "Docker is not running. Start Docker Desktop first."; exit 1; }

random_string() {
  # 24 random letters and digits
  LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24 || true
}

echo "==> 1/7 Starting minikube (docker driver) if needed"
if ! minikube status --format '{{.Host}}' 2>/dev/null | grep -q Running; then
  START_ARGS=(--driver=docker)
  DOCKER_MEM_MB=$(( $(docker info --format '{{.MemTotal}}') / 1024 / 1024 ))
  if [ "$DOCKER_MEM_MB" -ge 4000 ]; then START_ARGS+=(--memory=3072); fi
  minikube start "${START_ARGS[@]}"
else
  echo "minikube is already running"
fi
kubectl config use-context minikube >/dev/null

echo "==> 2/7 Building the image inside minikube"
# Build from the project folder (a relative path works for minikube.exe on Windows)
minikube image build -t "$IMAGE" .
# "minikube image build" can print an error and still exit 0, so check the result
if ! minikube image ls 2>/dev/null | grep -q "incident-board:local"; then
  echo "Image build failed: $IMAGE was not found inside minikube"
  exit 1
fi

echo "==> 3/7 Creating namespace and secrets"
kubectl apply -f k8s/00-namespace.yaml
# Secrets are created only once. MySQL keeps its first password inside its
# volume, so changing the secret later would lock the app out of the database.
if ! kubectl -n "$NS" get secret mysql-secret >/dev/null 2>&1; then
  kubectl -n "$NS" create secret generic mysql-secret \
    --from-literal=root-password="$(random_string)" \
    --from-literal=password="$(random_string)"
  echo "created mysql-secret with random values"
fi
if ! kubectl -n "$NS" get secret grafana-secret >/dev/null 2>&1; then
  kubectl -n "$NS" create secret generic grafana-secret \
    --from-literal=admin-password="$(random_string)"
  echo "created grafana-secret with random values"
fi

echo "==> 4/7 Creating monitoring ConfigMaps from the files in monitoring/"
make_cm() {
  kubectl -n "$NS" create configmap "$@" --dry-run=client -o yaml | kubectl apply -f -
}
make_cm prometheus-config --from-file=prometheus.yml=monitoring/prometheus/prometheus.yml
make_cm grafana-datasources --from-file=datasource.yml=monitoring/grafana/provisioning/datasources/datasource.yml
make_cm grafana-providers --from-file=dashboards.yml=monitoring/grafana/provisioning/dashboards/dashboards.yml
make_cm grafana-dashboards --from-file=incident-board.json=monitoring/grafana/dashboards/incident-board.json

echo "==> 5/7 Applying Kubernetes manifests"
APP_EXISTED=false
kubectl -n "$NS" get deployment app >/dev/null 2>&1 && APP_EXISTED=true
kubectl apply -f k8s/
if [ "$APP_EXISTED" = true ]; then
  # Same image tag, new build: restart so pods pick up the new image
  kubectl -n "$NS" rollout restart deployment/app
fi

echo "==> 6/7 Waiting for everything to be ready"
for d in mysql app prometheus grafana; do
  kubectl -n "$NS" rollout status "deployment/$d" --timeout=900s
done
kubectl -n "$NS" get pods

echo "==> 7/7 Opening local ports (kubectl port-forward, running in the background)"
APP_PORT="$APP_PORT" PROM_PORT="$PROM_PORT" GRAFANA_PORT="$GRAFANA_PORT" "$ROOT/scripts/open-ports.sh"
