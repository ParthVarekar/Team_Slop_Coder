<div align="center">

<h1>Weft</h1>

<p><strong>Local-first coordination, observability, and verification for developers and coding agents working in the same repository.</strong></p>

<p>
  <a href="#inside-mission-control">Product Tour</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#solo-quickstart">Solo Quickstart</a> ·
  <a href="#team-quickstart">Team Quickstart</a> ·
  <a href="#adapters-and-fidelity">Adapters</a> ·
  <a href="#security-model">Security</a>
</p>

<p>
  <a href="docs/media/weft-advert.mp4">
    <img src="docs/media/weft-hero.gif" alt="Team SlopCoder launch film — local-first coordination, live stream, reservation gate, AST overlap detection, and verified merges" width="880" />
  </a>
</p>

<p>
  <sub>Team SlopCoder launch film generated purely in code via HyperFrames + GSAP (<a href="docs/advert/"><code>docs/advert/</code></a>) · <a href="docs/media/weft-advert.mp4">Watch 32s 1080p MP4 (2.1 MB)</a></sub>
</p>

</div>

Weft lets coding agents keep running in their native tools while collecting normalized events, coordinating tasks and file reservations, catching textual and AST symbol overlap before merge, managing task worktrees, and gating task completion on real validation evidence.

**Status:** unpublished source preview (`0.0.0`). There is no published npm package or registry image. Use a source checkout, a locally built daemon tarball, or the local Docker setup described below.

## Inside Mission Control

All views below are served locally from the built daemon UI (`weft start`) or the Vite development server (`127.0.0.1:5173`).

### 1. Live Activity Stream & Task Inspector

Virtualizes grouped hook events across agents (`Claude Code`, `Codex`, file watcher) with category/session/repo/task filtering, prompt-turn jump navigation, task claims, handoff bundles, and persistent task comments.

<p align="center">
  <img src="docs/media/ui-stream.png" alt="Weft Mission Control live grouped stream and Task Inspector" width="880" />
</p>

### 2. Pre-Merge Conflicts & L1/L2 Symbol Overlap

Runs non-mutating `git merge-tree` textual checks alongside Tree-sitter L1 symbol overlap and L2 signature-impact analysis before branches collide in `origin`.

<p align="center">
  <img src="docs/media/ui-conflicts.png" alt="Weft pre-merge conflict gate and L1/L2 AST symbol overlap detection" width="880" />
</p>

### 3. Changes & Split Diff Viewer

Compacted workspace file tree with kind filters (`all`, `modified`, `added`, `deleted`, `renamed`, `untracked`), word-level `Unified` and `Split` diffs, unchanged-line folding, `200 KB`/`1 MB` safety caps, and secret redaction.

<p align="center">
  <img src="docs/media/ui-changes.png" alt="Weft Changes file tree and Split diff viewer" width="880" />
</p>

### 4. Validation Matrix, TIA & Contract Gates

Executes operator-configured local checks (`full` or TIA `affected` selection), displays run history with redacted logs, runs contract gates (`oasdiff`, `buf`, `squawk`, `prisma`, `custom`), and distinguishes `Self-validated` from `Independent` cross-device runs.

<p align="center">
  <img src="docs/media/ui-validation.png" alt="Weft Validation checks matrix, TIA finder, and run history" width="880" />
</p>

### 5. Merge Queue, Failure Attribution & Safe Revert

Coordinates server-leased CAS merges (`weft-server` in team mode), ranks suspect commits since the healthy baseline, confirms regressions via revert-test, and executes conflict-safe reverts after snapshotting auto-WIP.

<p align="center">
  <img src="docs/media/ui-merge-health.png" alt="Weft Merge Queue, culprit attribution, and safe revert view" width="880" />
</p>

## Architecture

| Component                   | Runs where                                              | Responsibilities                                                                                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Daemon (`weft`)             | Each developer machine                                  | Authenticated local HTTP API, static UI serving, adapter translation, redaction, SQLite WAL store, durable outbox, file watching, symbol index, worktrees, conflict checks, validation, merge execution, MCP stdio bridge                  |
| Team server (`weft-server`) | One self-hosted host                                    | Fastify API, Postgres migrations, idempotent ingest, task CAS, comments, event search, reservations, conflict cards, merge-queue leases, validation evidence, health baselines, RBAC/audit, SSE, notification webhooks, optional static UI |
| Postgres 16                 | With the team server                                    | Shared events, projections, credentials (hashed tokens), encrypted webhook secrets, task comments, and audit records                                                                                                                       |
| UI                          | Daemon (`weft start`), Vite dev, or optional server dir | Local view through the daemon (`127.0.0.1:7421` or Vite proxy), or team view using a server URL, project ID, and bearer token                                                                                                              |
| Git origin                  | Your existing GitHub/GitLab/Gitea/other host            | Branches and integration refs; daemons perform Git operations                                                                                                                                                                              |

In solo mode the daemon works offline and sends nothing to a team server. In team mode it batches redacted protocol events through a durable local outbox; the server deduplicates ingest and fans out team/coordination SSE. The current implementation does **not** upload source trees or diffs, run a server-side Git mirror, or execute checks on the server.

## Requirements

- Node.js 24 or newer and pnpm 11.25.0 for source development/packaging
- Git 2.38 or newer for `merge-tree` conflict and merge-queue support
- npm for installing the local daemon tarball
- Docker with Compose v2 for the team-server/Postgres stack

## Solo quickstart

From a source checkout:

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @weft/daemon start
```

The daemon listens on `127.0.0.1:7421`, stores state under `.weft`, and automatically serves the built browser UI at `http://127.0.0.1:7421` when `apps/ui/dist` (or an adjacent `ui-dist` in packaged tarballs) is present. You can also pass `--ui-dir <dir>` or set `WEFT_UI_DIR`. In another terminal:

```bash
node apps/daemon/dist/cli.js status
node apps/daemon/dist/cli.js repo add /absolute/path/to/repository
```

For active UI development with hot reload, `pnpm --filter @weft/ui dev` remains supported at `http://127.0.0.1:5173` (proxying `/v1` and `/healthz` to the daemon). Stop the daemon with `node apps/daemon/dist/cli.js stop` or `Ctrl+C`. A repository must already be a Git clone. Validation has no checks until you configure them; see [Configuration](#configuration).

With an installed daemon, use `weft start`, `weft repo add ...`, `weft repo list`, `weft repo scan <id>`, `weft repo wip <id>`, `weft status`, and `weft stop`. When `pnpm build` runs before `pnpm package:daemon`, the packaged tarball bundles `ui-dist` so `weft start` serves the UI directly at `http://127.0.0.1:7421`.

### Provider setup (`weft init` and MCP)

Start the daemon first (`weft start`) so `.weft/identity.json` exists, then configure provider hooks and/or MCP with `weft init`:

```bash
weft init --dry-run                      # preview all supported providers without writing
weft init                                # install HTTP hooks (user scope, all providers)
weft init --provider claude-code --mcp   # install only MCP config for Claude Code
weft init --hooks --mcp                  # install both HTTP hooks and MCP config
```

Supported `--provider` values are `claude-code`, `codex`, `cursor`, `qoder`, `opencode`, `antigravity`, and `all` (default). `weft init` merges idempotently while preserving your existing hooks and MCP servers:

| Flag                | Default      | Purpose                                                                                         |
| ------------------- | ------------ | ----------------------------------------------------------------------------------------------- |
| `--provider <name>` | `all`        | `claude-code`, `codex`, `cursor`, `qoder`, `opencode`, `antigravity`, or `all`                  |
| `--hooks`           | on (default) | Install/remove hook entries (default unless `--mcp` is passed without `--hooks`)                |
| `--mcp`             | off          | Install/remove `weft mcp` stdio entry (on `--uninstall`, removes both hooks and MCP if no flag) |
| `--scope <scope>`   | `user`       | `user` writes home/XDG config files; `project` writes repository-local config files             |
| `--dry-run`         | `false`      | Print planned file changes without writing; redacts live `hook_secret` values from stdout       |
| `--uninstall`       | `false`      | Remove only Weft hook and/or MCP entries from provider configs                                  |

`weft init` also honors `--data-dir`, `--host`, `--port`, and `--config`. OpenCode bridges SSE `/event` frames to `POST /v1/opencode/event` rather than using native HTTP hooks, so `weft init --hooks` emits a note for OpenCode while `--mcp` configures `opencode.json`. Google Antigravity configures command hooks (`weft hook antigravity`) in `~/.gemini/config/hooks.json` (`--scope user`) or `.agents/hooks.json` (`--scope project`), and MCP in `~/.gemini/config/mcp_config.json` or `.agents/mcp_config.json`.

> **Security note (`--scope project`):** `weft init --scope project` **never** writes the raw `hook_secret` from `.weft/identity.json` into repository files. Instead, it writes `"Authorization": "Bearer $WEFT_HOOK_SECRET"` with `"allowedEnvVars": ["WEFT_HOOK_SECRET"]`. Export `WEFT_HOOK_SECRET` in your shell before launching your agent, or use `--scope user` (which writes user hook files with owner-only `0600` permissions where supported).

To configure an MCP client manually instead, point it at:

```json
{
  "mcpServers": {
    "weft": {
      "command": "weft",
      "args": ["mcp", "--data-dir", "/absolute/path/to/.weft"]
    }
  }
}
```

For a source checkout, replace `weft` with `node` and pass the absolute path to `apps/daemon/dist/cli.js` as the first argument. The MCP process talks to the running daemon over HTTP and does not open a second SQLite store. Weft does not install or launch provider agents.

## Team quickstart

1. Start Postgres and the team server with [docs/self-hosting.md](docs/self-hosting.md). The default published port is loopback-only.
2. Idempotently seed the organization, team, project, initial user, device, and project-scoped API token using `weft-server bootstrap`, or provision tenants/users via the bootstrap-admin HTTP API (`/v1/admin/orgs`, `/v1/admin/teams`, `/v1/admin/projects`, `/v1/admin/users`) as documented in [docs/self-hosting.md](docs/self-hosting.md).
3. Start each daemon with environment-only credentials:

   ```bash
   export WEFT_MODE=team
   export WEFT_SERVER_URL=http://127.0.0.1:7420
   export WEFT_PROJECT_ID=proj_...       # the ID created during bootstrap
   export WEFT_DEVICE_ID=dev_...        # this machine's registered ID
   export WEFT_SERVER_TOKEN=...         # keep in a secret manager/shell environment
   pnpm --filter @weft/daemon start
   ```

   Use `weft start` for an installed daemon. IDs use a prefix plus 26 Crockford Base32 characters. Do not commit tokens or put them in provider hook payloads.

4. Register repositories with `weft repo add`. Open the UI served by the daemon (`http://127.0.0.1:7421`), `pnpm --filter @weft/ui dev` (`http://127.0.0.1:5173`), or an optional `WEFT_SERVER_UI_DIR` / `--ui-dir` bundle on `weft-server` (note that the root Docker image still ships server-only without UI or Git). Choose **Team** in Connection settings and enter the server URL, project ID, and API token.

The server coordinates state but never runs Git or validation commands. A daemon with a merge-queue lease performs Git operations and another registered daemon must supply independent validation evidence for queue-gated completion. Solo validation is labeled self-validation.

## UI workspace & shortcuts

The UI connects to the local daemon (default) or a team server and exposes five workspace views in the top bar and left ScopeRail, a list pane (`Sessions`, `Tasks`, and `Repositories` locally or `Inbox` in team mode), and a right-hand `Inspector`:

| Area               | Capabilities                                                                                                                                                                                                                                                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stream**         | Virtualized grouped live event stream, pause/resume, category/session/repo/task/search filters, and prompt-turn jump navigation                                                                                                                                                                                                                             |
| **Changes**        | Local-mode repository, worktree, and branch selector; compacted file tree with kind filters (`all`, `modified`, `added`, `deleted`, `renamed`, `untracked`); `Unified` / `Split` diff viewer with word-level diffs, unchanged-line folding (`>6` lines), `>200 KB` line-only mode, `>1 MB` safety disable, and binary notice                                |
| **Conflicts**      | **Local mode:** branch candidate selector, `merge-tree` textual gate + pairwise file overlap (`Detect conflicts`), L1/L2 symbol overlaps & signature impacts (`Detect overlaps`), or full sweep. **Team mode:** server conflict cards with filters, evidence trail, audit history, and explicit human `Resolve` / `Dismiss`                                 |
| **Validation**     | Configured checks matrix, local `Run validation` (`full` or `affected` selection), TIA **Affected-tests finder**, **Contract gates** (`oasdiff`, `buf`, `squawk`, `prisma`, `custom`), and run history with expandable redacted check logs and `Self-validated` vs `Independent` badges                                                                     |
| **Merge & Health** | Merge queue table, executor lease status, branch enqueue, local `Run merge/tick` / team `Requeue`, latest healthy baseline & regressions, local commit attribution scorer, `Confirm via revert-test`, and explicitly confirmed `Safe revert…` (snapshots auto-WIP first and aborts cleanly on conflict)                                                     |
| **Inspector**      | Event payload details; session details; notification triage; task claims/release, field editing, concurrent `edit_conflict` resolution, lifecycle transitions, local worktree provision/WIP/remove, validation & unverified completion claims, team dependencies, deterministic **Handoff bundle** (+ optional external recap), and persistent **Comments** |
| **Admin modal**    | `Adapters` tab (live `GET /v1/adapters` manifests, fidelity, and `PreToolUse` enforcement vs fail-open limits), `Webhooks` tab (team-mode webhook CRUD, one-time HMAC signing secret, rotate, deliveries/attempts, revoke), and `Connection & Retention` links                                                                                              |

Keyboard shortcuts (single-key shortcuts ignore inputs, editable elements, and open dialogs; `Esc` closes active overlays):

| Shortcut                 | Action                                                                            |
| ------------------------ | --------------------------------------------------------------------------------- |
| `Cmd/Ctrl + K`, `/`      | Open command palette                                                              |
| `Cmd/Ctrl + ,`           | Open Settings & Administration (`Adapters & Webhooks`)                            |
| `?`                      | Toggle keyboard shortcuts help                                                    |
| `Esc`                    | Close active overlay or cancel pending `G` chord                                  |
| `G` then `I`             | Go to Inbox (team mode)                                                           |
| `G` then `S` / `T`       | Go to Sessions / Tasks & Stream                                                   |
| `G` then `C` / `V` / `Q` | Go to Changes & Diff / Validation & TIA / Merge Queue & Health                    |
| `J` / `K`                | Select next / previous item in active list                                        |
| `1` / `2` / `3`          | Triage selected notification in team mode (`1`/`2` mark done, `3` save for later) |
| `E`                      | Expand / collapse focused group in `Stream` view                                  |
| `{` / `}`                | Jump to previous / next prompt turn in `Stream` view                              |

## Adapters and fidelity

Adapters normalize provider data into protocol-v1 events. Fidelity describes what the adapter can observe; enforcement is a separate capability.

| Provider            | Transport / endpoint                                               | Fidelity and limits                                                                  |
| ------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Claude Code         | Native hooks → `POST /v1/hooks/claude`                             | High; synchronous PreToolUse is the only HTTP hard-block boundary                    |
| Antigravity         | Command bridge (`weft hook antigravity`) → `/v1/hooks/antigravity` | High; synchronous `PreToolUse` supports `decision: "deny"` hard blocks               |
| Codex Hooks         | Native hooks → `POST /v1/hooks/codex`                              | High telemetry, but provider failures are fail-open; reservations remain advisory    |
| Codex legacy notify | Command/HTTP bridge → `POST /v1/notify/codex`                      | Low; turn-complete status only, no enforcement                                       |
| OpenCode            | SSE frames bridged to `POST /v1/opencode/event`                    | High after-the-fact telemetry; observe-only, no pre-tool blocking                    |
| Qoder               | Native hooks → `POST /v1/hooks/qoder`                              | High telemetry; current response is advisory, not a provider-native deny contract    |
| Cursor              | Beta hooks → `POST /v1/hooks/cursor`                               | Medium; fail-open, subagent/unknown hooks omitted, wire format needs re-verification |
| Cline               | SDK/OTel push → `POST /v1/cline/event`                             | Medium; reported lifecycle/results only, observe-only                                |
| Generic CLI         | Wrapper events → `POST /v1/generic-cli/event`                      | Low; process/command/file lifecycle, no tool transcript or enforcement               |
| Aider               | Wrap/poll events → `POST /v1/aider/event`                          | Low; lifecycle, reported commits and file changes, observe-only                      |

Every `/v1/` daemon request except `/v1/bootstrap` (and static UI assets) requires the per-machine bearer secret. Do not assume an adapter sees full transcripts, subagents, or every edit. Check `GET /v1/adapters` or the UI **Adapters** tab for runtime capability manifests.

## Configuration

Configuration precedence is CLI flags, then environment, then JSON file, then defaults. A minimal daemon file is:

```json
{
  "mode": "solo",
  "dataDir": ".weft",
  "privacy": { "syncScope": "metadata", "redactSecrets": true },
  "validation": {
    "timeoutMs": 120000,
    "checks": [{ "check_id": "unit", "command": "pnpm", "args": ["test"], "selection": "full" }]
  }
}
```

Pass it with `weft start --config /path/to/weft.json`. Checks are operator-authored local executable/argv pairs, run directly with `shell: false`, a scrubbed environment, timeouts, capped output, and redaction. They are never accepted from remote API requests.

Common environment settings:

| Variable                                                    | Purpose / default                                                                                                    |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `WEFT_DATA_DIR`                                             | State directory; `.weft`                                                                                             |
| `WEFT_MODE`                                                 | `solo` or `team`; `solo`                                                                                             |
| `WEFT_HOOK_HOST`, `WEFT_HOOK_PORT`                          | API bind; `127.0.0.1:7421`                                                                                           |
| `WEFT_UI_DIR`                                               | Static UI directory (`--ui-dir`); auto-discovers `ui-dist` or `apps/ui/dist` when unset                              |
| `WEFT_SERVER_URL`                                           | Team server URL; unset                                                                                               |
| `WEFT_PROJECT_ID`, `WEFT_DEVICE_ID`                         | Registered team identities; generated locally if unset                                                               |
| `WEFT_SERVER_TOKEN`                                         | Project API token; unset                                                                                             |
| `WEFT_SYNC_SCOPE`                                           | Accepted values `metadata`, `diffs`, `full`; **leave at `metadata`** because only event/metadata sync is implemented |
| `WEFT_REDACT_SECRETS`                                       | Redact before persistence/broadcast; `true`                                                                          |
| `WEFT_GIT_BINARY`                                           | Git executable; `git`                                                                                                |
| `WEFT_VALIDATION_TIMEOUT_MS`, `WEFT_VALIDATION_CONCURRENCY` | Local check limits                                                                                                   |
| `WEFT_LOG_LEVEL`                                            | `trace`, `debug`, `info`, `warn`, `error`, or `fatal`; `info`                                                        |

The core config source defines additional retention, recap, and resolver settings. LLM recap is off by default. Server/Compose settings are in [docs/self-hosting.md](docs/self-hosting.md).

## Security model

- **Local-first:** solo mode does not require a server. Daemon APIs bind to loopback by default. Never expose the daemon directly to a network: its unauthenticated `/v1/bootstrap` returns the hook secret to a caller that can reach it.
- **Local credentials & hooks:** `.weft/identity.json` contains a generated hook secret and is created with owner-only permissions where supported. A process running as the same OS user can still read it; this is a documented residual risk. `weft init --scope project` references `$WEFT_HOOK_SECRET` rather than writing raw secrets into repository files.
- **Static UI serving:** both daemon and server static UI handlers enforce path-traversal, double-encoded segment, and `realpath` symlink-containment checks inside the configured UI root, set `X-Content-Type-Options: nosniff`, and never shadow `/v1/*` or `/healthz`.
- **Team authorization:** every `/v1/` server route requires a bearer credential. Project tokens are stored only as SHA-256 hashes, are revocable/expiring, and are constrained by project membership and viewer/member/admin scopes. Data queries are project-scoped; management actions and denials are audited.
- **Bootstrap admin:** the server generates a new admin secret at startup and stores it in the server state volume (`server.json`). Provisioning routes (`/v1/admin/orgs`, `/v1/admin/teams`, `/v1/admin/projects`, `/v1/admin/users`) accept only this bootstrap secret (project-scoped tokens receive `403 bootstrap_only`). Protect `server.json` and use the admin credential only for initial provisioning and issuing project tokens.
- **Redaction:** secret patterns/entropy redaction runs before event persistence and broadcast, and validation output, diffs, task comments, and `/v1/config` check commands are redacted (`server.token` and `recap.token` are omitted from `/v1/config`). Redaction is heuristic, not a guarantee against every secret or provider-specific encoding. Keep it enabled and review payloads before team use.
- **Webhooks:** per-webhook secrets are AES-256-GCM encrypted with project/id/version binding. `WEFT_SERVER_WEBHOOK_MASTER_KEY` is environment-only, is rejected from JSON config, and must be backed up securely. Private webhook endpoints are blocked by default.
- **No remote execution:** the server never executes Git, checks, or arbitrary commands. Validation runs only on a developer daemon using local operator configuration. Weft is not an agent sandbox; treat prompts, tool output, diffs, and agent-authored text as untrusted data.
- **Transport/browser:** the server does not terminate TLS. Use an authenticated TLS reverse proxy or SSH tunnel for remote access and restrict CORS. The team UI persists its bearer token in browser local storage; use a least-privilege token and avoid shared browsers.

## Local daemon tarball

`pnpm package:daemon` builds the daemon and its workspace references, stages compiled internal packages under `node_modules/@weft`, rewrites `workspace:*` ranges to exact local versions, bundles those internal packages, hoists their external runtime dependencies into the daemon manifest, stages `apps/ui/dist` as `ui-dist` when present, and creates a standard npm-compatible tarball:

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm package:daemon
npm install --global ./dist/packages/weft-daemon-0.0.0.tgz
weft --help
```

The output is `dist/packages/weft-daemon-0.0.0.tgz`. This is a local distribution workflow, not a claim of npm registry availability. External dependencies are resolved by npm; the package includes no native binaries. A clean machine needs registry access (or a populated npm cache), and `better-sqlite3` may need a matching prebuild or native build tools. Optional `@parcel/watcher` support depends on the platform. If `pnpm build` (or `pnpm --filter @weft/ui build`) was run beforehand, `ui-dist` is included and `weft start` serves the browser UI directly; otherwise `weft start` runs daemon/API + MCP only. The daemon tarball does not include the team server, Docker image, or provider agents. Version `0.0.0` is a preview placeholder.

## Measured preview results

Latest local measurements from Windows x64 with 16 available CPUs. These are reproducible development gates, not a hosted SLA or a claim of production acceptance.

| Check                  | Latest result                                                                                                         | Scope                                                                                                            |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Unit/integration suite | 87 files, 997 tests passed                                                                                            | Source tree, including real embedded-Postgres server tests                                                       |
| Local UI golden path   | Event→UI p95 74.27 ms; idle CPU 0.31%; RSS 121.2 MB                                                                   | Real daemon, Vite UI, hook ingest, SSE, repository/task workflow, retention dry run                              |
| UI event flood         | 30,000/30,000 accepted at 500.03 events/s; 60.00 fps; frame p95 16.7 ms; INP p98 15.3 ms; zero long tasks/page errors | Production UI in headless Chromium with real team server, Postgres, HTTP ingest and SSE; excludes daemon/watcher |
| SSE catch-up           | 10,000 events in 61.53 ms                                                                                             | Loopback connect plus complete frame catch-up and sequence validation                                            |
| SSE fan-out            | 100 clients, 5,000 events, 500,000 deliveries, zero invalid clients                                                   | Team-server Node process; excludes embedded Postgres and load generator                                          |
| Outbox reconnect       | 10,000/10,000 shipped and persisted in 572.68 ms; zero duplicates/rejections                                          | Real SQLite outbox and shipper against team server/Postgres after forced offline attempt                         |
| Daemon pipeline burst  | 50,040/50,040 persisted at 4,998.9 events/s; zero rejections                                                          | Pipeline and SQLite only; excludes HTTP, watcher, indexer, UI and validation children                            |
| Initial UI JavaScript  | 116,526 gzip bytes against a 307,200-byte budget                                                                      | Built entry scripts/modulepreloads; excludes CSS, fonts, images and lazy chunks                                  |
| Docker runtime         | 18 isolation, security and persistence checks passed                                                                  | Real Compose build, Postgres 16, forced server/database recreation and preserved named volumes                   |
| Daemon package smoke   | Clean npm install, CLI, event persistence, graceful stop, clean/unclean restart and pidfile cleanup passed            | Fresh temporary npm prefix and the packaged daemon tarball; no source-checkout runtime                           |
| Daemon soak (20 min)   | 12,040 persisted; pending 0; RSS +4.904% **PASS**; heap +0.807%                                                       | Post-GC smoke at 10 events/s; CPU, handles and RSS ceilings pass; not the 24-hour acceptance run                 |

Re-run the gates with `pnpm test:e2e`, `pnpm test:e2e:polish`, `pnpm bench:ui`, `pnpm bench:catchup`, `pnpm bench:fanout`, `pnpm bench:outbox`, `pnpm bench:load`, and `pnpm bench:bundle`. Soak growth uses median acknowledged post-GC RSS/heap samples; raw pre-GC readings remain diagnostic. The 5% growth limits and 150 MB low-load RSS ceiling are unchanged, and post-warmup peak RSS is also gated. Writable SQLite connections cap the native page cache at 4 MiB; the latest 20-minute post-GC run passes every gate. Docker and package verification are complete; the actual 24-hour acceptance soak has not run.

## Development checks

Use focused checks while iterating, especially on a busy machine:

```bash
pnpm exec tsc -b apps/daemon/tsconfig.json
pnpm exec vitest run apps/daemon/src/api.test.ts
node_modules/.bin/eslint scripts/package-daemon.mjs
node_modules/.bin/prettier --check README.md docs/self-hosting.md scripts/package-daemon.mjs docker-compose.yml package.json apps/daemon/package.json eslint.config.js
pnpm package:daemon
```

Maintainer checks are `pnpm typecheck`, `pnpm lint`, `pnpm test`, the `pnpm test:e2e*` scripts (including `pnpm test:e2e:polish` for the static-UI workspace smoke), and `pnpm check` (build + lint + unit tests). Validate Compose with `docker compose config --quiet` after supplying `POSTGRES_PASSWORD` in the environment. These commands are not evidence that performance gates or a 24-hour soak have passed.
