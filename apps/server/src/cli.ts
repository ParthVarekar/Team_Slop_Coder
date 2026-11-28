#!/usr/bin/env node
import {
  chmodSync,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  realpathSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import { loadConfig, mergeConfig } from '@weft/core';
import {
  loadServerConfig,
  ServerConfigSchema,
  SERVER_ENV_MAP,
  type ServerConfig,
} from './config.js';
import { AuthService, type Role } from './auth.js';
import { openCentralDatabase } from './db.js';
import { ProvisioningService, type BootstrapInput, type BootstrapResult } from './provisioning.js';
import { createServer } from './server.js';

export interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string>;
}

const BOOLEAN_FLAGS = new Set(['help', 'with-device']);

export function parseArgs(argv: string[]): ParsedArgs {
  const [command = 'help', ...rest] = argv;
  const flags: Record<string, string> = {};
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as string;
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const eqIndex = arg.indexOf('=');
    if (eqIndex > 2) {
      flags[arg.slice(2, eqIndex)] = arg.slice(eqIndex + 1);
      continue;
    }
    const key = arg.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = 'true';
      continue;
    }
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('-')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = 'true';
    }
  }
  return { command, positionals, flags };
}

function readFileFlag(flags: Record<string, string>): unknown {
  return flags.config ? JSON.parse(readFileSync(flags.config, 'utf8')) : undefined;
}

export function resolveConfig(flags: Record<string, string>): ServerConfig {
  const file = readFileFlag(flags);
  const overrides: Record<string, unknown> = {};
  if (flags['data-dir']) overrides.dataDir = flags['data-dir'];
  if (flags['database-url']) overrides.databaseUrl = flags['database-url'];
  if (flags.host) overrides.host = flags.host;
  if (flags.port) overrides.port = Number(flags.port);
  if (flags['log-level']) overrides.logLevel = flags['log-level'];
  if (flags['cors-origin']) overrides.corsOrigin = flags['cors-origin'];
  if (flags['ui-dir']) overrides.uiDir = flags['ui-dir'];
  // Fold flags into the file layer so required fields (databaseUrl) validate,
  // then re-apply them last so flags win over the environment.
  const fileObj =
    file && typeof file === 'object' && !Array.isArray(file)
      ? (file as Record<string, unknown>)
      : {};
  const base = loadServerConfig({ file: mergeConfig(fileObj, overrides) });
  return ServerConfigSchema.parse(
    mergeConfig(base as unknown as Record<string, unknown>, overrides),
  );
}

// status/stop only need the endpoint + data dir, not a database URL.
const ConnectionSchema = ServerConfigSchema.pick({ host: true, port: true, dataDir: true });
type Connection = z.infer<typeof ConnectionSchema>;

function resolveConnection(flags: Record<string, string>): Connection {
  const file = readFileFlag(flags);
  const base = loadConfig(ConnectionSchema, ConnectionSchema.parse({}), {
    ...(file ? { file } : {}),
    envMap: SERVER_ENV_MAP,
  });
  const overrides: Record<string, unknown> = {};
  if (flags['data-dir']) overrides.dataDir = flags['data-dir'];
  if (flags.host) overrides.host = flags.host;
  if (flags.port) overrides.port = Number(flags.port);
  return ConnectionSchema.parse(mergeConfig(base as unknown as Record<string, unknown>, overrides));
}

interface ServerState {
  pid: number;
  admin_secret: string;
  host: string;
  port: number;
}

function readState(dataDir: string): ServerState | null {
  const statePath = join(dataDir, 'server.json');
  if (!existsSync(statePath)) return null;
  return JSON.parse(readFileSync(statePath, 'utf8')) as ServerState;
}

const HELP = `weft-server — self-hosted team coordination server (one process + Postgres)

Usage: weft-server <command> [flags]

Commands:
  start      Run the team server in the foreground (applies central migrations)
  stop       Stop a running server (authenticated HTTP shutdown, pidfile fallback)
  status     Query a running server's /healthz
  bootstrap  Idempotently seed org, team, project, user, memberships, and optional device/token

Flags:
  --config <file>        JSON config file
  --data-dir <dir>       State directory (default .weft-server)
  --database-url <url>   Postgres connection URL (required for start, bootstrap)
  --host <host>          API bind host (default 127.0.0.1)
  --port <port>          API bind port (default 7420)
  --log-level <lvl>      trace|debug|info|warn|error|fatal
  --cors-origin <list>   Browser origins allowed to call the API (default *;
                         comma-separated allowlist to restrict)
  --ui-dir <dir>         Optional directory with built browser UI assets (disabled when unset)

Bootstrap flags:
  --org-name <name>      Organization name (default "Local organization")
  --org-slug <slug>      Organization slug (default "local")
  --team-name <name>     Team name (default "Local team")
  --team-slug <slug>     Team slug (default "local")
  --project-name <name>  Project name (default "Local project")
  --project-slug <slug>  Project slug (default "local")
  --email <email>        Initial user email (default "developer@example.invalid")
  --display-name <name>  Initial user display name (default "Developer")
  --role <role>          Initial membership/token role: viewer|member|admin (default "admin")
  --role-global <role>   Global user role: viewer|member|admin (default matches --role)
  --device-id <id>       Optional device ID to seed/upsert
  --hostname <host>      Optional device hostname (seeds a device if set)
  --os <os>              Optional device OS (seeds a device if set)
  --with-device          Seed a device even without --hostname/--os/--device-id
  --issue-token [name]   Issue a project-scoped API token and print it in JSON output
  --token-name <name>    Name for the issued token (default "bootstrap")
  --expires-in-days <n>  Optional token expiry in days

Environment:
  WEFT_DATABASE_URL, WEFT_SERVER_HOST, WEFT_SERVER_PORT,
  WEFT_SERVER_DATA_DIR, WEFT_LOG_LEVEL, WEFT_SERVER_CORS_ORIGIN,
  WEFT_SERVER_UI_DIR, WEFT_SERVER_WEBHOOKS_ENABLED, WEFT_SERVER_WEBHOOK_MASTER_KEY,
  WEFT_SERVER_WEBHOOK_POLL_INTERVAL_MS, WEFT_SERVER_WEBHOOK_TIMEOUT_MS,
  WEFT_SERVER_WEBHOOK_CONCURRENCY, WEFT_SERVER_WEBHOOK_BACKOFF_BASE_MS,
  WEFT_SERVER_WEBHOOK_BACKOFF_CAP_MS, WEFT_SERVER_WEBHOOK_MAX_ATTEMPTS,
  WEFT_SERVER_WEBHOOK_MAX_DELIVERY_AGE_MS, WEFT_SERVER_WEBHOOK_RESPONSE_CAP_BYTES,
  WEFT_SERVER_WEBHOOK_ALLOW_PRIVATE_ENDPOINTS
  The webhook master key is environment-only (32-byte hex or base64).
`;

async function start(flags: Record<string, string>): Promise<void> {
  const config = resolveConfig(flags);
  const adminSecret = randomBytes(32).toString('hex');
  const statePath = join(config.dataDir, 'server.json');

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.logger.info({ signal }, 'shutting down');
    await server.close();
    if (existsSync(statePath)) rmSync(statePath);
    process.exit(0);
  };

  const server = await createServer(config, {
    adminSecret,
    onShutdown: () => void shutdown('http-request'),
  });
  const address = await server.listen();
  mkdirSync(config.dataDir, { recursive: true });
  writeFileSync(
    statePath,
    JSON.stringify(
      { pid: process.pid, admin_secret: adminSecret, host: config.host, port: config.port },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  chmodSync(statePath, 0o600);
  server.logger.info({ address, pid: process.pid, dataDir: config.dataDir }, 'weft server ready');
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

async function status(flags: Record<string, string>): Promise<void> {
  const conn = resolveConnection(flags);
  const state = readState(conn.dataDir);
  const host = state?.host ?? conn.host;
  const port = state?.port ?? conn.port;
  const url = `http://${host}:${port}/healthz`;
  try {
    const res = await fetch(url);
    const body = (await res.json()) as { ok?: unknown };
    console.log(JSON.stringify(body, null, 2));
    if (!res.ok || body.ok !== true) {
      console.error(`weft server unhealthy at ${url}`);
      process.exitCode = 1;
    }
  } catch {
    console.error(`weft server not reachable at ${url}`);
    process.exitCode = 1;
  }
}

async function stop(flags: Record<string, string>): Promise<void> {
  const conn = resolveConnection(flags);
  const state = readState(conn.dataDir);
  if (!state) {
    console.error('no running server (server.json absent); start it first (weft-server start)');
    process.exitCode = 1;
    return;
  }
  const statePath = join(conn.dataDir, 'server.json');
  const base = `http://${state.host}:${state.port}`;
  // Prefer the authenticated HTTP shutdown: it runs cleanup on every platform
  // (process.kill signals are unreliable on Windows).
  try {
    const res = await fetch(`${base}/v1/shutdown`, {
      method: 'POST',
      headers: { authorization: `Bearer ${state.admin_secret}` },
    });
    if (res.ok) {
      console.log('server shutting down gracefully');
      return;
    }
  } catch {
    /* not reachable over HTTP; fall back to signalling the pidfile */
  }
  try {
    process.kill(state.pid, 'SIGTERM');
    console.log(`sent SIGTERM to server pid ${state.pid}`);
  } catch (err) {
    console.error(`could not signal pid ${state.pid}: ${String(err)}`);
    rmSync(statePath);
    process.exitCode = 1;
  }
}

export async function bootstrapCommand(flags: Record<string, string>): Promise<BootstrapResult> {
  const config = resolveConfig(flags);
  const db = await openCentralDatabase(config.databaseUrl);
  try {
    const provisioning = new ProvisioningService(db.pool);
    const auth = new AuthService(db.pool);
    const issueFlag = flags['issue-token'];
    const issueToken = issueFlag !== undefined && issueFlag !== 'false';
    const tokenName =
      flags['token-name'] ??
      (issueFlag && issueFlag !== 'true' && issueFlag !== 'false' ? issueFlag : undefined);
    const input: BootstrapInput = {
      ...(flags['org-name'] ? { orgName: flags['org-name'] } : {}),
      ...(flags['org-slug'] ? { orgSlug: flags['org-slug'] } : {}),
      ...(flags['team-name'] ? { teamName: flags['team-name'] } : {}),
      ...(flags['team-slug'] ? { teamSlug: flags['team-slug'] } : {}),
      ...(flags['project-name'] ? { projectName: flags['project-name'] } : {}),
      ...(flags['project-slug'] ? { projectSlug: flags['project-slug'] } : {}),
      ...(flags.email ? { email: flags.email } : {}),
      ...(flags['display-name'] ? { displayName: flags['display-name'] } : {}),
      ...(flags.role ? { role: flags.role as Role } : {}),
      ...(flags['role-global'] ? { roleGlobal: flags['role-global'] as Role } : {}),
      ...(flags['device-id'] ? { deviceId: flags['device-id'] } : {}),
      ...(flags.hostname ? { hostname: flags.hostname } : {}),
      ...(flags.os ? { os: flags.os } : {}),
      ...(flags['with-device'] === 'true' ? { withDevice: true } : {}),
      ...(issueToken ? { issueToken: true } : {}),
      ...(tokenName ? { tokenName } : {}),
      ...(flags['expires-in-days'] ? { expiresInDays: Number(flags['expires-in-days']) } : {}),
    };
    return await provisioning.bootstrap(input, auth);
  } finally {
    await db.close();
  }
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (flags.help === 'true') {
    console.log(HELP);
    return;
  }
  try {
    switch (command) {
      case 'start':
        await start(flags);
        break;
      case 'stop':
        await stop(flags);
        break;
      case 'status':
        await status(flags);
        break;
      case 'bootstrap': {
        const result = await bootstrapCommand(flags);
        console.log(JSON.stringify(result, null, 2));
        break;
      }
      default:
        console.log(HELP);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

function isCliEntrypoint(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(arg);
  } catch {
    return resolve(fileURLToPath(import.meta.url)) === resolve(arg);
  }
}

if (isCliEntrypoint()) void main();
