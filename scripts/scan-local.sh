#!/usr/bin/env bash
# Runs the same security checks as the CI pipeline, on your own machine.
# Scanners run from their official Docker images, so nothing needs installing.
#
# Usage:
#   scripts/scan-local.sh                 run everything
#   scripts/scan-local.sh gitleaks npm    run only the named checks
# Checks: gitleaks, semgrep, trivy-image, trivy-config, npm-audit
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

IMAGE="incident-board:scan"
LOG_DIR="$(mktemp -d)"

# Git Bash on Windows rewrites paths such as /var/run/docker.sock and /src.
# Turn that off and hand Docker a Windows-style path for the project folder.
MOUNT="$ROOT"
case "$(uname -s)" in
  MINGW* | MSYS*)
    export MSYS_NO_PATHCONV=1
    MOUNT="$(pwd -W)"
    ;;
esac

GITLEAKS_IMAGE="${GITLEAKS_IMAGE:-zricethezav/gitleaks:v8.30.1}"
SEMGREP_IMAGE="${SEMGREP_IMAGE:-semgrep/semgrep:1.187.0}"
TRIVY_IMAGE="${TRIVY_IMAGE:-aquasec/trivy:0.76.2}"

NAMES=()
RESULTS=()

record() {
  NAMES+=("$1")
  RESULTS+=("$2")
}

# run_check <name> <command...>  : runs a command, stores PASS or FAIL and its log
run_check() {
  local name="$1"
  shift
  echo ">>> $name"
  if "$@" >"$LOG_DIR/$name.log" 2>&1; then
    record "$name" PASS
  else
    record "$name" FAIL
    echo "    FAILED. Last lines of output:"
    tail -n 25 "$LOG_DIR/$name.log" | sed 's/^/    | /'
  fi
}

check_gitleaks() {
  # Scans the commit history of the current branch (HEAD) for secrets.
  docker run --rm -v "$MOUNT:/repo" "$GITLEAKS_IMAGE" git /repo \
    --log-opts="HEAD" --redact --no-banner --exit-code 1
}

check_semgrep() {
  docker run --rm -v "$MOUNT:/src" -w /src "$SEMGREP_IMAGE" semgrep scan \
    --config p/javascript --config p/nodejs --config p/expressjs \
    --error --metrics=off --quiet .
}

build_image() {
  docker build -q -t "$IMAGE" . >/dev/null
}

check_trivy_image() {
  build_image || return 1
  # --ignore-unfixed: skip vulnerabilities that have no patch available yet
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v trivy-cache:/root/.cache \
    "$TRIVY_IMAGE" image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 "$IMAGE"
}

check_trivy_config() {
  # Looks for misconfigurations in the Dockerfile and Kubernetes YAML.
  docker run --rm -v "$MOUNT:/src" -v trivy-cache:/root/.cache "$TRIVY_IMAGE" config \
    --severity HIGH,CRITICAL --exit-code 1 --skip-dirs node_modules --skip-dirs .git /src
}

check_npm_audit() {
  npm audit --audit-level=high
}

ALL=(gitleaks semgrep trivy-image trivy-config npm-audit)
SELECTED=("$@")
if [ ${#SELECTED[@]} -eq 0 ]; then
  SELECTED=("${ALL[@]}")
fi

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start Docker Desktop (or the docker service) and try again."
  exit 2
fi

for check in "${SELECTED[@]}"; do
  case "$check" in
    gitleaks) run_check gitleaks check_gitleaks ;;
    semgrep) run_check semgrep check_semgrep ;;
    trivy-image) run_check trivy-image check_trivy_image ;;
    trivy-config) run_check trivy-config check_trivy_config ;;
    npm-audit) run_check npm-audit check_npm_audit ;;
    *)
      echo "Unknown check: $check (choose from: ${ALL[*]})"
      exit 2
      ;;
  esac
done

echo
echo "+-----------------+--------+"
echo "| Check           | Result |"
echo "+-----------------+--------+"
FAILED=0
for i in "${!NAMES[@]}"; do
  printf "| %-15s | %-6s |\n" "${NAMES[$i]}" "${RESULTS[$i]}"
  if [ "${RESULTS[$i]}" != "PASS" ]; then FAILED=1; fi
done
echo "+-----------------+--------+"
echo "Full logs: $LOG_DIR"

if [ "$FAILED" -eq 0 ]; then
  echo "ALL CHECKS PASSED"
  exit 0
fi
echo "SOME CHECKS FAILED"
exit 1
