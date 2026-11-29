import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export interface HookBridgeOptions {
  provider: string;
  baseUrl: string;
  dataDir: string;
  explicitDataDir?: boolean;
  cwd?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  stdinText?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readSecretFile(identityPath: string): string | null {
  if (!existsSync(identityPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(identityPath, 'utf8')) as { hook_secret?: unknown };
    return typeof parsed.hook_secret === 'string' && parsed.hook_secret.length > 0
      ? parsed.hook_secret
      : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the local daemon's `hook_secret` for command-hook execution without
 * embedding secrets in `hooks.json`. Checks `$WEFT_HOOK_SECRET`, explicit
 * `--data-dir`, payload workspace/cwd paths (since Antigravity invokes command
 * hooks from the directory containing `hooks.json`), cwd, parent dir, and home.
 */
export function resolveHookBridgeSecret(
  payload: Record<string, unknown>,
  options: Pick<HookBridgeOptions, 'dataDir' | 'explicitDataDir' | 'cwd' | 'homeDir' | 'env'>,
): string | null {
  const env = options.env ?? process.env;
  const envSecret = env.WEFT_HOOK_SECRET?.trim();
  if (envSecret) return envSecret;

  const cwd = options.cwd ?? process.cwd();
  const home = options.homeDir ?? homedir();
  const candidates: string[] = [];

  if (options.explicitDataDir) {
    candidates.push(join(resolve(cwd, options.dataDir), 'identity.json'));
  }

  const payloadCwd = typeof payload.cwd === 'string' && payload.cwd.length > 0 ? payload.cwd : null;
  if (payloadCwd) candidates.push(join(resolve(payloadCwd), '.weft', 'identity.json'));

  const workspaces = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
  for (const ws of workspaces) {
    if (typeof ws === 'string' && ws.length > 0) {
      candidates.push(join(resolve(ws), '.weft', 'identity.json'));
    }
  }

  candidates.push(join(resolve(cwd, options.dataDir), 'identity.json'));
  candidates.push(join(dirname(resolve(cwd)), '.weft', 'identity.json'));
  candidates.push(join(home, '.weft', 'identity.json'));

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    const secret = readSecretFile(candidate);
    if (secret) return secret;
  }
  return null;
}

/** Read all text from standard input until EOF. */
export async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function defaultDecision(isPreToolUse: boolean): Record<string, unknown> {
  return isPreToolUse ? { decision: 'allow' } : {};
}

/**
 * Bridge a synchronous command hook (`weft hook antigravity`) between stdin/stdout
 * JSON and the daemon's HTTP `/v1/hooks/<provider>` endpoint. Fails open so an
 * offline or restarting daemon never blocks the host agent unnecessarily.
 */
export async function runHookBridge(options: HookBridgeOptions): Promise<Record<string, unknown>> {
  if (options.provider !== 'antigravity') {
    throw new Error(`Unsupported command-hook provider: ${options.provider}`);
  }

  const rawText = options.stdinText ?? (await readAllStdin());
  let payload: Record<string, unknown> | null = null;
  try {
    payload = rawText.trim() ? asRecord(JSON.parse(rawText)) : null;
  } catch {
    return {};
  }
  if (!payload) return {};

  const hookEventName = payload.hookEventName ?? payload.hook_event_name;
  const isPreToolUse = hookEventName === 'PreToolUse';
  const secret = resolveHookBridgeSecret(payload, options);
  if (!secret) {
    return defaultDecision(isPreToolUse);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(`${options.baseUrl}/v1/hooks/antigravity`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(options.timeoutMs ?? 2500),
    });
    const body = asRecord(await res.json().catch(() => null));
    if (isPreToolUse) {
      if (body?.decision === 'deny') {
        return {
          decision: 'deny',
          ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
        };
      }
      return { decision: 'allow' };
    }
    return {};
  } catch {
    return defaultDecision(isPreToolUse);
  }
}
