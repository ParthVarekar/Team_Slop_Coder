# Self-hosting the Weft team server

The root `Dockerfile` builds the **team server only**; `docker-compose.yml` adds Postgres 16. Daemons stay on developer machines. The image contains no Git executable, source checkout, UI bundle, or validation runner, so the server cannot execute Git or checks.

The build uses Node 24, the pinned pnpm version, `pnpm-lock.yaml`, a daemon-independent server TypeScript build, and `pnpm deploy --legacy --prod` for an isolated runtime tree. Nothing is published to a registry by these files.

## Start

Use Bash or an equivalent shell with a URL-safe database password supplied by your secret manager. A randomly generated hex password is suitable; do not commit it or put it in a tracked `.env` file.

```bash
export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
docker compose up --build -d
docker compose ps
curl -fsS http://127.0.0.1:7420/healthz
```

Persist `POSTGRES_PASSWORD` securely for future restarts. Losing it does not erase the database, but you will need a deliberate Postgres password-recovery procedure. Migrations apply automatically when the server starts.

- `server` is reachable only at `127.0.0.1:${WEFT_PORT:-7420}` by default.
- `db` publishes no host port and sits on an internal backend network; only the server shares that network. The server also joins a separate frontend network for the loopback-published API.
- Named volumes `weft-postgres` and `weft-server` hold database and server state.
- Both services have healthchecks; the server waits for Postgres to become healthy.
- The server runs as `node` with a read-only root filesystem, dropped capabilities, and a writable state volume.

Useful operations:

```bash
docker compose logs -f server
docker compose restart server
docker compose down          # keeps both volumes
# docker compose down -v    # destructive: deletes the database and server state
```

Back up Postgres and protect the server-state volume before upgrades. `server.json` contains the current bootstrap admin secret. Treat runtime data and database dumps as sensitive even though API tokens are hashed and webhook secrets are encrypted.

## One-time project bootstrap

Use either the idempotent `weft-server bootstrap` CLI or the bootstrap-admin provisioning HTTP API.

### Option A: `weft-server bootstrap` CLI

`weft-server bootstrap` connects to Postgres, runs migrations if needed, and idempotently seeds an organization, team, project, initial user, team/project memberships, and optionally a device and project-scoped API token (printing JSON to stdout):

```bash
docker compose exec -T server node dist/cli.js bootstrap \
  --org-name "Local organization" --org-slug local \
  --team-name "Local team" --team-slug local \
  --project-name "Local project" --project-slug local \
  --email developer@example.invalid --display-name Developer \
  --role admin --with-device --hostname developer-machine --os local \
  --issue-token developer-machine --expires-in-days 90
```

Relevant bootstrap flags:

- `--org-name`, `--org-slug`, `--team-name`, `--team-slug`, `--project-name`, `--project-slug`
- `--email`, `--display-name`, `--role` (`viewer|member|admin`, default `admin`), `--role-global`
- `--device-id`, `--hostname`, `--os`, `--with-device` (seeds a device row)
- `--issue-token [name]`, `--token-name <name>`, `--expires-in-days <n>` (issues a one-time raw project token in JSON output)

### Option B: Bootstrap-admin HTTP provisioning API

When provisioning additional organizations, teams, projects, or users against a running server, use the bootstrap-admin HTTP routes with the `admin_secret` from `server.json`. These endpoints strictly require the bootstrap secret; project-scoped tokens receive `403 bootstrap_only`.

```bash
ADMIN_SECRET=$(docker compose exec -T server node -e "process.stdout.write(require('/var/lib/weft/server.json').admin_secret)")

ORG_ID=$(curl -fsS -X POST http://127.0.0.1:7420/v1/admin/orgs \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Acme","slug":"acme"}' \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.parse(s).organization.id))")

TEAM_ID=$(curl -fsS -X POST http://127.0.0.1:7420/v1/admin/teams \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H 'Content-Type: application/json' \
  -d "{\"orgId\":\"$ORG_ID\",\"name\":\"Core\",\"slug\":\"core\"}" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.parse(s).team.id))")

PROJECT_ID=$(curl -fsS -X POST http://127.0.0.1:7420/v1/admin/projects \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H 'Content-Type: application/json' \
  -d "{\"teamId\":\"$TEAM_ID\",\"name\":\"Monorepo\",\"slug\":\"monorepo\"}" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.parse(s).project.id))")

USER_ID=$(curl -fsS -X POST http://127.0.0.1:7420/v1/admin/users \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H 'Content-Type: application/json' \
  -d "{\"orgId\":\"$ORG_ID\",\"email\":\"developer@example.invalid\",\"displayName\":\"Developer\",\"roleGlobal\":\"member\"}" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.parse(s).user.id))")

unset ADMIN_SECRET
```

All four provisioning paths also support `GET` listing (with optional `?orgId=` on `/v1/admin/teams` and `/v1/admin/users`, and `?teamId=` on `/v1/admin/projects`). Add project membership and register devices via `POST /v1/admin/members` and `POST /v1/admin/devices`.

## Issue a project token

If you did not pass `--issue-token` to `weft-server bootstrap`, read the runtime-generated bootstrap secret without adding it to a file and call `POST /v1/admin/tokens` (also available to project `admin` tokens). The raw project token is returned once; capture it in your shell/secret manager and do not paste it into committed configuration.

```bash
ADMIN_SECRET=$(docker compose exec -T server node -e "process.stdout.write(require('/var/lib/weft/server.json').admin_secret)")
TOKEN=$(curl -fsS -X POST http://127.0.0.1:7420/v1/admin/tokens \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H 'Content-Type: application/json' \
  -d "{\"projectId\":\"$PROJECT_ID\",\"deviceId\":\"$DEVICE_ID\",\"role\":\"member\",\"name\":\"developer-machine\",\"expiresInDays\":90}" \
  | node -e "let s=''; process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.parse(s).token))")
unset ADMIN_SECRET
```

The bootstrap secret rotates on every server start; project tokens remain valid until expiry or revocation. Use viewer tokens for read-only UI users and separate device tokens for daemons. Revoke through `/v1/admin/tokens/:id/revoke?projectId=...`.

## Connect a daemon and UI

On each developer machine, using the installed daemon:

```bash
export WEFT_MODE=team
export WEFT_SERVER_URL=http://127.0.0.1:7420
export WEFT_PROJECT_ID="$PROJECT_ID"
export WEFT_DEVICE_ID="$DEVICE_ID"
export WEFT_SERVER_TOKEN="$TOKEN"
weft start
```

From a source checkout, use `pnpm --filter @weft/daemon start` instead. Register clones with `weft repo add /path/to/repo`.

You can open the browser UI from:

- A daemon with built UI assets (`weft start`, serving at `http://127.0.0.1:7421`)
- Vite dev (`pnpm --filter @weft/ui dev` at `http://127.0.0.1:5173`)
- An optional static UI directory configured directly on `weft-server` via `--ui-dir <dir>` or `WEFT_SERVER_UI_DIR` (disabled by default; throws on startup if the path or `index.html` is missing). The root `Dockerfile` still ships **server-only without UI or Git**, so static UI serving from a containerized server requires mounting built UI files and setting `WEFT_SERVER_UI_DIR`.

In the UI, open Connection settings, select **Team**, and enter the server URL, project ID, and token. The UI stores that token in browser local storage.

For remote access, prefer an SSH tunnel such as `ssh -L 7420:127.0.0.1:7420 user@server`. If you deliberately publish through a reverse proxy, terminate TLS there, restrict `WEFT_SERVER_CORS_ORIGIN` to the UI origin (or serve the UI from the same origin via `WEFT_SERVER_UI_DIR`), and protect the host with network controls. Do not expose the developer daemon or its `/v1/bootstrap` endpoint.

## Environment reference

| Variable                                      | Default / requirement                                                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`                           | Required; URL-safe secret from the environment, no default                                                                |
| `WEFT_PORT`                                   | Host port `7420`, bound to `127.0.0.1`                                                                                    |
| `WEFT_LOG_LEVEL`                              | `info`                                                                                                                    |
| `WEFT_SERVER_CORS_ORIGIN`                     | `*` in server config (`http://127.0.0.1:5173` in `docker-compose.yml`); comma-separated allowlist for specific UI origins |
| `WEFT_SERVER_UI_DIR`                          | Unset (disabled); optional directory containing built UI static assets (`--ui-dir`)                                       |
| `WEFT_SERVER_WEBHOOKS_ENABLED`                | `false`                                                                                                                   |
| `WEFT_SERVER_WEBHOOK_MASTER_KEY`              | Unset; required only when webhooks are enabled; exactly 32 bytes encoded as hex or base64                                 |
| `WEFT_SERVER_WEBHOOK_ALLOW_PRIVATE_ENDPOINTS` | `false`; set to `true` only for explicitly trusted private endpoints                                                      |

The master key is passed through only when it exists in the server environment; leaving it unset is valid while webhooks are disabled. `WEFT_SERVER_WEBHOOK_ALLOW_PRIVATE_ENDPOINTS` is also forwarded and defaults to `false`.

Webhook secrets are encrypted with AES-256-GCM. Supply the master key only through the environment/secret manager; JSON config cannot provide it. Generate a key with `openssl rand -hex 32` and back it up securely. Losing or changing it makes existing encrypted webhook secrets undecryptable. Private webhook targets remain blocked unless an operator explicitly sets `WEFT_SERVER_WEBHOOK_ALLOW_PRIVATE_ENDPOINTS=true` for a trusted network.

## Local verification

An isolated Compose project on Windows x64 passed 18 runtime checks: image build and health, non-root runtime user, read-only root filesystem, dropped capabilities, loopback-only API publishing, no published Postgres port, internal backend networking, frontend-to-Postgres isolation, no Git executable in the server image, writable `/tmp`, unwritable `/app`, and `server.json` mode `600`. The same run verified SQL bootstrap, project-token issuance, unauthenticated rejection, authenticated task mutation, retention status, bootstrap-secret rotation on restart, stale-secret rejection, token validity after restart, and task persistence after forced server and Postgres container recreation with named volumes preserved. Verification-created containers, networks, volumes, and the local server image were removed afterward.

The daemon tarball was installed into a fresh temporary npm prefix and passed `weft --help`, daemon health, 10 persisted hook events, `weft status`, graceful `weft stop`, clean restart recovery, forced unclean restart recovery, identity/hook-secret preservation, event persistence, and final pidfile cleanup.

These are local functional and isolation checks, not a hosted SLA, production upgrade test, or completed 24-hour acceptance soak.

## Current boundaries

- Bootstrap provisioning routes (`/v1/admin/orgs`, `/v1/admin/teams`, `/v1/admin/projects`, `/v1/admin/users`) accept only the bootstrap `admin_secret` from `server.json` (not project tokens or end-user login).
- The root Docker image ships server-only without a UI bundle or Git (static UI serving requires mounting built assets and setting `WEFT_SERVER_UI_DIR` / `--ui-dir`).
- Team sync is redacted event/metadata sync; `diffs`/`full` config values do not enable source upload or server-side analysis.
- The server records merge leases, validation evidence, task comments, and event history (`GET /v1/events/search`) but never runs Git, checks, or remote commands.
- This is a local preview build, not a published image or a production upgrade/HA system. No performance or long-soak completion is implied.
