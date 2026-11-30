# Incident Board

Incident Board is a small security incident tracker built with Node.js, Express and MySQL.
The app is small on purpose. The real project is the pipeline around it:
every push is checked for leaked secrets, insecure code and vulnerable packages before an image is published.
The image runs in Docker or in a local Kubernetes cluster (minikube) and is watched with Prometheus and Grafana.

## Architecture

```mermaid
flowchart LR
    Dev[Developer pushes code] --> GH[GitHub Actions pipeline]
    subgraph Gates[Security gates, in order]
        direction TB
        G1[Gitleaks: secrets] --> G2[ESLint + Jest tests]
        G2 --> G3[Semgrep: code analysis]
        G3 --> G4[npm audit: packages]
        G4 --> G5[Docker build]
        G5 --> G6[Trivy: image scan]
    end
    GH --> Gates
    Gates -->|only on main, all green| GHCR[(GHCR image registry)]
    GHCR -.->|same image, built from the same Dockerfile| APP
    subgraph MK[minikube cluster]
        APP[Incident Board x2] --> DB[(MySQL)]
        PROM[Prometheus] -->|scrapes /metrics every 5s| APP
        GRAF[Grafana dashboard] --> PROM
    end
```

## The tools, in one line each

| Tool | What it is |
|---|---|
| **Docker** | Packs the app and everything it needs into one image that runs the same on every machine. |
| **Docker Compose** | Starts several containers (app, MySQL, Prometheus, Grafana) together with one command. |
| **GitHub Actions** | GitHub's built-in robot that runs our checks automatically on every push. |
| **Gitleaks** | Searches code and git history for passwords, tokens and keys that should never be committed. |
| **Semgrep** | Reads the source code looking for risky patterns, such as SQL built from user input (this is called SAST). |
| **Trivy** | Scans the Docker image for known vulnerabilities, and the Dockerfile and Kubernetes YAML for unsafe settings. |
| **npm audit** | Checks the npm packages we use against a list of known security problems. |
| **Kubernetes** | Runs containers across machines, restarts them when they crash and keeps the wanted number running. |
| **minikube** | A tiny Kubernetes cluster that runs on your own laptop, for learning and testing. |
| **Prometheus** | Collects numbers (metrics) from the app every few seconds and stores them. |
| **Grafana** | Draws the Prometheus numbers as dashboards and graphs. |
| **ESLint / Jest** | ESLint checks code style and mistakes. Jest runs the automatic tests. |

## What is in the repo

```
src/            Express API (routes, validation, metrics, database code)
public/         Frontend: plain HTML, CSS and JavaScript
migrations/     SQL that creates the incidents table
tests/          Jest + Supertest tests (need a real MySQL)
monitoring/     Prometheus config and Grafana datasource + dashboard
k8s/            Kubernetes YAML (plain files, no Helm)
scripts/        scan-local.sh, deploy-local.sh, open-ports.sh, teardown-local.sh
.github/        The CI/CD pipeline
```

## How to run it

You need: Docker Desktop (or Docker on Linux), Node 24, and for Kubernetes `kubectl` and `minikube`.
On Windows use **Git Bash** for the `.sh` scripts. On Linux any bash works.

### Option 1: Docker Compose (easiest)

```bash
docker compose up -d --build
```

| What | URL |
|---|---|
| App | http://localhost:3000 |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3001 (user `admin`, password `admin`) |
| Dashboard | http://localhost:3001/d/incident-board |

Stop it with `docker compose down` (add `-v` to also delete the data).
The passwords in `docker-compose.yml` are local-only defaults. Copy `.env.example` to `.env` to change them.

### Option 2: minikube (Kubernetes)

```bash
scripts/deploy-local.sh      # starts minikube, builds the image, deploys everything
scripts/teardown-local.sh    # deletes the namespace (add --stop-minikube to stop the cluster too)
```

The script prints the URLs (app on http://localhost:8080, Prometheus on :9091, Grafana on :3002)
and the random Grafana password. Passwords are generated on your machine and never committed.
The first run is slow because minikube downloads about 1 GB of images. If the localhost links stop working
later (for example after you delete a pod), run `scripts/open-ports.sh`.

### Running the tests

```bash
docker compose -f docker-compose.test.yml up -d --wait   # throw-away MySQL on port 3307
npm ci
npm run lint
npm test
docker compose -f docker-compose.test.yml down
```

### Running the security scans on your laptop

```bash
scripts/scan-local.sh                  # all five checks, prints a PASS/FAIL table
scripts/scan-local.sh gitleaks semgrep # only some of them
```

The scanners run from their official Docker images, so nothing else needs installing.

## API

| Method | Path | What it does |
|---|---|---|
| GET | `/api/incidents?severity=&status=` | List incidents, optionally filtered |
| POST | `/api/incidents` | Create (`title`, `description`, `severity`) |
| PATCH | `/api/incidents/:id/status` | Move forward: open → investigating → closed |
| DELETE | `/api/incidents/:id` | Delete |
| GET | `/api/stats` | Counts by status and severity |
| GET | `/health` | Liveness: is the app up? |
| GET | `/ready` | Readiness: can the app reach the database? |
| GET | `/metrics` | Prometheus metrics |

## Pipeline stages

Each stage needs the one before it, so the first red stage stops everything after it.

| # | Stage (job) | Tool | What it catches | If it fails |
|---|---|---|---|---|
| 1 | `secrets-scan` | Gitleaks | Passwords, API keys and tokens in the code or its history | Pipeline stops. Nothing else runs. |
| 2 | `lint-and-test` | ESLint, Jest, MySQL service | Code mistakes and broken behaviour | Pipeline stops. |
| 3 | `sast` | Semgrep | Insecure code patterns (SQL injection, XSS, unsafe eval) | Pipeline stops. |
| 4 | `dependency-audit` | `npm audit --audit-level=high` | Packages with HIGH or CRITICAL known vulnerabilities | Pipeline stops. |
| 5 | `build-image` | Docker | Dockerfile that does not build | Pipeline stops. |
| 6 | `image-scan` | Trivy | HIGH or CRITICAL vulnerabilities in the image, unsafe Dockerfile or Kubernetes settings. A SARIF report is kept as a downloadable artifact. | Pipeline stops. Nothing is published. |
| 7 | `publish` | Docker + GHCR | (nothing, it only ships) | Only runs on `main` when 1 to 6 are green. Pushes `ghcr.io/<owner>/incident-board` tagged with the commit SHA and `latest`. |

## Demo branches

`main` is always green. Each demo branch has exactly one planted problem and fails at a different gate.
Everything after the red job is skipped, and nothing is published.

| Branch | The planted problem | Red job (checked on GitHub) | Also caught locally by |
|---|---|---|---|
| `demo/leaked-secret` | A fake AWS key in `config/aws.js` | `secrets-scan` | `scripts/scan-local.sh gitleaks` |
| `demo/vulnerable-package` | `lodash@4.17.20` (known HIGH CVEs) | `dependency-audit` | `npm-audit` and `trivy-image` |
| `demo/sql-injection` | A query built with `'...' + req.params.id` | `sast` | `scripts/scan-local.sh semgrep` |

On `demo/vulnerable-package`, the pipeline stops at `dependency-audit`, so `image-scan` never runs there.
Trivy would also fail on it: run `scripts/scan-local.sh trivy-image` on that branch to show it.
The secret in `demo/leaked-secret` is fake, but it is a real-looking key format on purpose, so the scanner reacts to it.

## Viva demo script (about 5 minutes)

Prepare before the demo: Docker Desktop is running, `scripts/deploy-local.sh` has been run once,
and you have the GitHub Actions page open (`gh repo view --web`, then the Actions tab).

**1. Green main (30 s)**

```bash
gh run list --branch main --limit 3
```

Say: "This is `main`. Every stage is green, so the image was published to GHCR."

**2. Push a leaked secret (60 s)**

```bash
git switch demo/leaked-secret
git log --oneline -2
gh run list --branch demo/leaked-secret --limit 1
```

Say: "This branch has a fake cloud access key in `config/aws.js`. Gitleaks found it in the first job,
so tests, build and publish never ran. The secret never reaches a registry."
(To do it live instead: create `config/aws.js` containing a key that looks like `AKIA` plus 16 capital letters and digits, commit and `git push`.)

**3. Show it blocked and fix it (60 s)**

```bash
gh run view "$(gh run list --branch demo/leaked-secret --limit 1 --json databaseId -q '.[0].databaseId')"
# secrets-scan is red, every later job is skipped
git switch main
```

Say: "To fix it, remove the key from the code and rotate the real key. Removing it from the latest commit is
not enough, because it stays in git history. Gitleaks scans the history too."

**4. The other two gates (45 s)**

```bash
gh run list --branch demo/vulnerable-package --limit 1   # red at dependency-audit
gh run list --branch demo/sql-injection --limit 1        # red at sast
```

Say: "A package with a known vulnerability stops at `npm audit`. SQL built with string concatenation
is caught by Semgrep. Each gate catches a different kind of problem."

**5. Grafana dashboard (60 s)**

```bash
scripts/open-ports.sh        # prints the Grafana URL and password (the cluster is already deployed)
```

Open the dashboard URL. Create an incident in the app, click START INVESTIGATING, and watch the stat panels,
the request rate and the p95 latency move (the dashboard refreshes every 5 seconds).
Say: "The app exposes `/metrics`. Prometheus scrapes it every 5 seconds and Grafana draws it.
The dashboard was provisioned from a file, nobody clicked it together."

**6. Self-healing (60 s)**

```bash
kubectl -n incident-board get pods -l app=app                 # two pods, both Running
POD=$(kubectl -n incident-board get pods -l app=app -o jsonpath='{.items[0].metadata.name}')
kubectl -n incident-board delete pod "$POD" --wait=false      # kill one
kubectl -n incident-board get pods -l app=app                 # a new pod is already starting
kubectl -n incident-board exec deploy/prometheus -- wget -qO- http://app:3000/ready   # the Service still answers
scripts/open-ports.sh                                         # only if your localhost links stopped working
```

Say: "I deleted a running pod. The Deployment wants 2 replicas, so Kubernetes started a new one straight away.
The Service kept sending traffic to the healthy pod, so the app never went down."

Heads-up: `kubectl port-forward` (used for the localhost links on Windows) is tied to one pod.
If you delete that pod, the localhost link stops until you run `scripts/open-ports.sh` again.
That is a limit of port-forward, not of the app. The `wget` line above proves the Service is fine.

**Questions you may get**

- *Why does the pipeline stop at the first red job?* Cheap, fast checks run first, so a leaked secret is found before any slow work happens.
- *Why scan the image and the packages?* `npm audit` looks at what we asked for. Trivy looks at what is really inside the image, including the operating system.
- *Is a secret safe once deleted?* No. It stays in git history, so the key must be rotated.

## Decisions I made, and why

- **JavaScript with CommonJS, Express 5, mysql2.** Fewest moving parts. Only 4 runtime dependencies (`express`, `mysql2`, `helmet`, `prom-client`), so scanners have little to flag.
- **`createApp(pool)` factory and one metrics registry per app.** Tests can build many apps without "metric already registered" errors.
- **Database retries at boot and a MySQL lock around migrate and seed.** The app can start before MySQL, and two replicas starting together will not both insert the sample data.
- **Parameterized queries only.** The only text joined into SQL is a fixed `WHERE` clause built from constants. All user values go in `?` placeholders.
- **No `innerHTML` in the frontend.** All text is added with `textContent`, and the Content Security Policy forbids inline scripts. Only Google Fonts is allowed as an outside source.
- **Helmet with an explicit CSP.** `upgrade-insecure-requests` is switched off because the app is served over plain http on localhost and in minikube.
- **Image: `node:24-slim`, multi-stage, non-root.** npm, npx, corepack and yarn are deleted from the final image because the app does not need them (they carried their own vulnerable packages). `apt-get upgrade` installs the latest Debian security patches.
- **`trivy --ignore-unfixed`.** Some Debian packages have HIGH CVEs with no patch available yet, and nobody can fix those. The gate blocks everything that has a fix.
- **One set of monitoring files.** Compose and Kubernetes both use `monitoring/`. The Kubernetes Service for the app is also called `app`, so one `prometheus.yml` works for both. `deploy-local.sh` turns the files into ConfigMaps.
- **Secrets are generated by the deploy script** and only created once, because MySQL keeps its first password inside its volume.
- **Kubernetes hardening.** The namespace enforces the `restricted` Pod Security level. All containers run as non-root with all Linux capabilities dropped, a read-only root filesystem, a default seccomp profile and resource limits.
- **Port-forward instead of `minikube service`.** With the docker driver on Windows, NodePorts are not reachable from the host. Port-forward gives the same `localhost` URLs everywhere. The Services are still NodePort, as required.
- **Prometheus and Grafana data is not persisted in Kubernetes.** They use `emptyDir`, since this is a demo. MySQL data is on a PersistentVolumeClaim.
- **Gitleaks scans `HEAD` history only,** not all branches. That keeps the demo branches' fake secret out of the scan of `main`.
- **Semgrep, Gitleaks and Trivy run from pinned Docker images** (same versions locally and in CI), and GitHub Actions are pinned to full commit SHAs.
- **SARIF as an artifact.** Uploading to the GitHub Security tab needs GitHub Advanced Security on private repos, so the SARIF file is kept as a downloadable artifact instead.
- **The scanned image is the published image.** `build-image` saves the image, `image-scan` scans that exact file, and `publish` pushes it. Nothing is rebuilt in between.
- **`.gitattributes` forces LF line endings** for scripts, YAML and code, because Windows CRLF breaks bash scripts and containers.
- **The CI MySQL service uses throw-away test passwords.** They protect nothing; they exist only inside the job.
