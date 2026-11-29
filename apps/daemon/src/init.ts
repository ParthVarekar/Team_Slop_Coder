import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';

export const INIT_PROVIDERS = [
  'claude-code',
  'codex',
  'cursor',
  'qoder',
  'opencode',
  'antigravity',
] as const;
export type ProviderName = (typeof INIT_PROVIDERS)[number];
export type InitProvider = ProviderName | 'all';
export type InitScope = 'user' | 'project';

const InitProviderSchema = z.enum([
  'claude-code',
  'codex',
  'cursor',
  'qoder',
  'opencode',
  'antigravity',
  'all',
]);
const InitScopeSchema = z.enum(['user', 'project']);

export const InitOptionsSchema = z.object({
  provider: InitProviderSchema.default('all'),
  mcp: z.boolean().optional(),
  hooks: z.boolean().optional(),
  scope: InitScopeSchema.default('user'),
  dryRun: z.boolean().default(false),
  uninstall: z.boolean().default(false),
  dataDir: z.string().min(1).default('.weft'),
  host: z.string().min(1).default('127.0.0.1'),
  port: z.number().int().min(1).max(65535).default(7421),
  homeDir: z.string().min(1).optional(),
  projectDir: z.string().min(1).optional(),
});

export type InitOptions = z.input<typeof InitOptionsSchema>;

export interface PlannedFileChange {
  provider: ProviderName;
  kind: 'hooks' | 'mcp' | 'note';
  path: string;
  format: 'json' | 'toml' | 'none';
  action: 'create' | 'update' | 'remove' | 'unchanged' | 'skip';
  content?: string;
  note?: string;
}

export interface InitResult {
  dryRun: boolean;
  uninstall: boolean;
  scope: InitScope;
  dataDir: string;
  baseUrl: string;
  changes: PlannedFileChange[];
  warnings: string[];
}

export class InitError extends Error {
  constructor(
    readonly code: 'missing_identity' | 'invalid_config' | 'invalid_options',
    message: string,
  ) {
    super(message);
    this.name = 'InitError';
  }
}

interface HookEventSpec {
  event: string;
  sync?: boolean;
  matcher?: string;
}

interface ClaudeStyleSpec {
  kind: 'claude-style';
  endpointPath: string;
  events: readonly HookEventSpec[];
  hooksPath: (ctx: ResolvedContext) => string;
  mcpKind: 'mcpServers' | 'codex-toml';
  mcpPath: (ctx: ResolvedContext) => string;
}

interface CursorStyleSpec {
  kind: 'cursor-style';
  endpointPath: string;
  events: readonly HookEventSpec[];
  hooksPath: (ctx: ResolvedContext) => string;
  mcpKind: 'mcpServers';
  mcpPath: (ctx: ResolvedContext) => string;
}

interface OpenCodeStyleSpec {
  kind: 'opencode-style';
  endpointPath: string;
  mcpPath: (ctx: ResolvedContext) => string;
}

interface AntigravityStyleSpec {
  kind: 'antigravity-style';
  hooksPath: (ctx: ResolvedContext) => string;
  mcpPath: (ctx: ResolvedContext) => string;
}

type ProviderSpec = ClaudeStyleSpec | CursorStyleSpec | OpenCodeStyleSpec | AntigravityStyleSpec;

interface ResolvedContext {
  scope: InitScope;
  dataDir: string;
  baseUrl: string;
  homeDir: string;
  projectDir: string;
  customHomeDir: boolean;
  dryRun: boolean;
  uninstall: boolean;
  doHooks: boolean;
  doMcp: boolean;
  hookTokenExpr: string;
  allowEnvVar: boolean;
  containsRawSecret: boolean;
  mcpArgs: string[];
  hookCommandArgs: string[];
}

const CLAUDE_EVENTS: readonly HookEventSpec[] = [
  { event: 'SessionStart' },
  { event: 'UserPromptSubmit' },
  { event: 'PreToolUse', sync: true, matcher: '*' },
  { event: 'PostToolUse', matcher: '*' },
  { event: 'PostToolUseFailure', matcher: '*' },
  { event: 'Notification' },
  { event: 'Stop' },
  { event: 'SubagentStop' },
  { event: 'SessionEnd' },
];

const CODEX_EVENTS: readonly HookEventSpec[] = [
  { event: 'SessionStart' },
  { event: 'UserPromptSubmit' },
  { event: 'PreToolUse', sync: true, matcher: '*' },
  { event: 'PermissionRequest', matcher: '*' },
  { event: 'PostToolUse', matcher: '*' },
  { event: 'Stop' },
  { event: 'Interrupt' },
  { event: 'SessionEnd' },
];

const QODER_EVENTS: readonly HookEventSpec[] = [
  { event: 'SessionStart' },
  { event: 'UserPromptSubmit' },
  { event: 'PreToolUse', sync: true, matcher: '*' },
  { event: 'PermissionRequest', matcher: '*' },
  { event: 'PostToolUse', matcher: '*' },
  { event: 'Stop' },
  { event: 'Interrupt' },
  { event: 'SessionEnd' },
];

const CURSOR_EVENTS: readonly HookEventSpec[] = [
  { event: 'sessionStart' },
  { event: 'preToolUse', sync: true },
  { event: 'beforeShellExecution', sync: true },
  { event: 'postToolUse' },
  { event: 'postToolUseFailure' },
  { event: 'afterShellExecution' },
  { event: 'afterFileEdit' },
  { event: 'stop' },
  { event: 'sessionEnd' },
];

const PROVIDER_SPECS: Record<ProviderName, ProviderSpec> = {
  'claude-code': {
    kind: 'claude-style',
    endpointPath: '/v1/hooks/claude',
    events: CLAUDE_EVENTS,
    hooksPath: (ctx) =>
      ctx.scope === 'user'
        ? join(ctx.homeDir, '.claude', 'settings.json')
        : join(ctx.projectDir, '.claude', 'settings.json'),
    mcpKind: 'mcpServers',
    mcpPath: (ctx) =>
      ctx.scope === 'user' ? join(ctx.homeDir, '.claude.json') : join(ctx.projectDir, '.mcp.json'),
  },
  codex: {
    kind: 'claude-style',
    endpointPath: '/v1/hooks/codex',
    events: CODEX_EVENTS,
    hooksPath: (ctx) =>
      ctx.scope === 'user'
        ? join(ctx.homeDir, '.codex', 'hooks.json')
        : join(ctx.projectDir, '.codex', 'hooks.json'),
    mcpKind: 'codex-toml',
    mcpPath: (ctx) =>
      ctx.scope === 'user'
        ? join(ctx.homeDir, '.codex', 'config.toml')
        : join(ctx.projectDir, '.codex', 'config.toml'),
  },
  cursor: {
    kind: 'cursor-style',
    endpointPath: '/v1/hooks/cursor',
    events: CURSOR_EVENTS,
    hooksPath: (ctx) =>
      ctx.scope === 'user'
        ? join(ctx.homeDir, '.cursor', 'hooks.json')
        : join(ctx.projectDir, '.cursor', 'hooks.json'),
    mcpKind: 'mcpServers',
    mcpPath: (ctx) =>
      ctx.scope === 'user'
        ? join(ctx.homeDir, '.cursor', 'mcp.json')
        : join(ctx.projectDir, '.cursor', 'mcp.json'),
  },
  qoder: {
    kind: 'claude-style',
    endpointPath: '/v1/hooks/qoder',
    events: QODER_EVENTS,
    hooksPath: (ctx) =>
      ctx.scope === 'user'
        ? join(ctx.homeDir, '.qoder', 'settings.json')
        : join(ctx.projectDir, '.qoder', 'settings.json'),
    mcpKind: 'mcpServers',
    mcpPath: (ctx) =>
      ctx.scope === 'user'
        ? join(ctx.homeDir, '.qoder', 'mcp.json')
        : join(ctx.projectDir, '.qoder', 'mcp.json'),
  },
  opencode: {
    kind: 'opencode-style',
    endpointPath: '/v1/opencode/event',
    mcpPath: (ctx) => {
      if (ctx.scope === 'project') return join(ctx.projectDir, 'opencode.json');
      const xdg = !ctx.customHomeDir ? process.env.XDG_CONFIG_HOME?.trim() : undefined;
      return join(xdg || join(ctx.homeDir, '.config'), 'opencode', 'opencode.json');
    },
  },
  antigravity: {
    kind: 'antigravity-style',
    hooksPath: (ctx) =>
      ctx.scope === 'user'
        ? join(ctx.homeDir, '.gemini', 'config', 'hooks.json')
        : join(ctx.projectDir, '.agents', 'hooks.json'),
    mcpPath: (ctx) =>
      ctx.scope === 'user'
        ? join(ctx.homeDir, '.gemini', 'config', 'mcp_config.json')
        : join(ctx.projectDir, '.agents', 'mcp_config.json'),
  },
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJsonObject(filePath: string): {
  exists: boolean;
  raw: string;
  data: Record<string, unknown>;
} {
  if (!existsSync(filePath)) return { exists: false, raw: '', data: {} };
  const raw = readFileSync(filePath, 'utf8');
  if (!raw.trim()) return { exists: true, raw, data: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new InitError(
      'invalid_config',
      `Invalid JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!isPlainRecord(parsed)) {
    throw new InitError('invalid_config', `Expected JSON object at root of ${filePath}`);
  }
  return { exists: true, raw, data: parsed };
}

function resolveSecret(
  dataDir: string,
  scope: InitScope,
  needSecret: boolean,
  dryRun: boolean,
  warnings: string[],
): { tokenExpr: string; allowEnvVar: boolean; containsRawSecret: boolean } {
  if (!needSecret) {
    return { tokenExpr: '', allowEnvVar: false, containsRawSecret: false };
  }
  if (scope === 'project') {
    warnings.push(
      'Project-scoped hooks reference $WEFT_HOOK_SECRET instead of writing a machine-local daemon secret into repository files. Export WEFT_HOOK_SECRET before starting your agent, or use --scope user.',
    );
    return { tokenExpr: '$WEFT_HOOK_SECRET', allowEnvVar: true, containsRawSecret: false };
  }

  const identityPath = join(dataDir, 'identity.json');
  let hookSecret: string | null = null;
  if (existsSync(identityPath)) {
    const parsed = readJsonObject(identityPath).data;
    if (typeof parsed.hook_secret === 'string' && parsed.hook_secret.length > 0) {
      hookSecret = parsed.hook_secret;
    }
  }

  if (!hookSecret) {
    if (!dryRun) {
      throw new InitError(
        'missing_identity',
        `No daemon identity found at ${identityPath}. Start the daemon first (weft start), or pass --mcp (MCP only) or --dry-run.`,
      );
    }
    warnings.push(
      `Daemon identity not found at ${identityPath}; using placeholder secret in dry-run preview.`,
    );
  }

  return {
    tokenExpr: hookSecret ?? '<WEFT_HOOK_SECRET>',
    allowEnvVar: false,
    containsRawSecret: hookSecret !== null,
  };
}

function isWeftHookUrl(value: unknown, endpointPath: string): boolean {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value).pathname === endpointPath;
  } catch {
    return false;
  }
}

function isWeftHookEntry(entry: unknown, endpointPath: string): boolean {
  return isPlainRecord(entry) && entry.type === 'http' && isWeftHookUrl(entry.url, endpointPath);
}

function makeHttpHookEntry(
  ctx: ResolvedContext,
  endpointPath: string,
  sync: boolean | undefined,
): Record<string, unknown> {
  return {
    type: 'http',
    url: `${ctx.baseUrl}${endpointPath}`,
    headers: { Authorization: `Bearer ${ctx.hookTokenExpr}` },
    ...(ctx.allowEnvVar ? { allowedEnvVars: ['WEFT_HOOK_SECRET'] } : {}),
    ...(sync ? {} : { async: true }),
  };
}

function stripWeftFromMatcherGroups(groups: unknown[], endpointPath: string): unknown[] {
  const cleaned: unknown[] = [];
  for (const group of groups) {
    if (!isPlainRecord(group) || !Array.isArray(group.hooks)) {
      cleaned.push(group);
      continue;
    }
    const kept = group.hooks.filter((h) => !isWeftHookEntry(h, endpointPath));
    if (kept.length > 0) cleaned.push({ ...group, hooks: kept });
  }
  return cleaned;
}

function buildClaudeStyleHooks(
  existing: Record<string, unknown>,
  spec: ClaudeStyleSpec,
  ctx: ResolvedContext,
): Record<string, unknown> {
  const root = { ...existing };
  const hooksMap = isPlainRecord(root.hooks) ? { ...root.hooks } : {};

  for (const ev of spec.events) {
    const rawList = hooksMap[ev.event];
    const current = Array.isArray(rawList) ? rawList : [];
    const nextGroups = stripWeftFromMatcherGroups(current, spec.endpointPath);

    if (!ctx.uninstall) {
      nextGroups.push({
        ...(ev.matcher ? { matcher: ev.matcher } : {}),
        hooks: [makeHttpHookEntry(ctx, spec.endpointPath, ev.sync)],
      });
    }

    if (nextGroups.length > 0) hooksMap[ev.event] = nextGroups;
    else delete hooksMap[ev.event];
  }

  if (Object.keys(hooksMap).length > 0) root.hooks = hooksMap;
  else delete root.hooks;
  return root;
}

function quoteShellArg(arg: string): string {
  return /\s/.test(arg) ? JSON.stringify(arg) : arg;
}

function buildAntigravityHooks(
  existing: Record<string, unknown>,
  ctx: ResolvedContext,
): Record<string, unknown> {
  const root = { ...existing };
  if (ctx.uninstall) {
    delete root.weft;
    return root;
  }
  const command = ['weft', 'hook', 'antigravity', ...ctx.hookCommandArgs]
    .map(quoteShellArg)
    .join(' ');
  const flatHandler = [{ type: 'command', command, timeout: 5 }];
  const toolGroup = [{ matcher: '*', hooks: flatHandler }];
  root.weft = {
    SessionStart: flatHandler,
    PreInvocation: flatHandler,
    PostInvocation: flatHandler,
    PreToolUse: toolGroup,
    PostToolUse: toolGroup,
    Stop: flatHandler,
  };
  return root;
}

function buildCursorHooks(
  existing: Record<string, unknown>,
  spec: CursorStyleSpec,
  ctx: ResolvedContext,
): Record<string, unknown> {
  const root: Record<string, unknown> = {
    ...(typeof existing.version === 'number' ? {} : { version: 1 }),
    ...existing,
  };
  const hooksMap = isPlainRecord(root.hooks) ? { ...root.hooks } : {};

  for (const ev of spec.events) {
    const rawList = hooksMap[ev.event];
    const current = Array.isArray(rawList) ? rawList : [];
    const kept = current.filter((entry) => !isWeftHookEntry(entry, spec.endpointPath));

    if (!ctx.uninstall) {
      kept.push(makeHttpHookEntry(ctx, spec.endpointPath, ev.sync));
    }

    if (kept.length > 0) hooksMap[ev.event] = kept;
    else delete hooksMap[ev.event];
  }

  if (Object.keys(hooksMap).length > 0) root.hooks = hooksMap;
  else delete root.hooks;
  return root;
}

function buildJsonMcpConfig(
  existing: Record<string, unknown>,
  containerKey: 'mcpServers' | 'mcp',
  entry: Record<string, unknown>,
  uninstall: boolean,
): Record<string, unknown> {
  const root = { ...existing };
  const servers = isPlainRecord(root[containerKey]) ? { ...root[containerKey] } : {};
  if (uninstall) delete servers.weft;
  else servers.weft = entry;
  if (Object.keys(servers).length > 0) root[containerKey] = servers;
  else delete root[containerKey];
  return root;
}

function buildCodexTomlMcp(existingRaw: string, mcpArgs: string[], uninstall: boolean): string {
  const sectionPattern =
    /(?:^|\r?\n)\[mcp_servers\.weft\][^\S\r\n]*(?:\r?\n(?![ \t]*\[)[^\r\n]*)*(?=\r?\n|$)/;
  const cleaned = existingRaw
    .replace(sectionPattern, '')
    .replace(/^\r?\n+/, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
  if (uninstall) {
    return cleaned ? `${cleaned}\n` : '';
  }
  const argsLiteral = `[${mcpArgs.map((arg) => JSON.stringify(arg)).join(', ')}]`;
  const block = `[mcp_servers.weft]\ncommand = "weft"\nargs = ${argsLiteral}`;
  return cleaned ? `${cleaned}\n\n${block}\n` : `${block}\n`;
}

function writeTextFile(filePath: string, content: string, sensitive: boolean): void {
  mkdirSync(dirname(filePath), { recursive: true });
  if (sensitive) writeFileSync(filePath, content, { mode: 0o600 });
  else writeFileSync(filePath, content);
}

function applyFileChange(
  provider: ProviderName,
  kind: 'hooks' | 'mcp',
  filePath: string,
  format: 'json' | 'toml',
  exists: boolean,
  previousRaw: string,
  nextRaw: string,
  ctx: ResolvedContext,
  sensitive: boolean,
): PlannedFileChange {
  if (ctx.uninstall) {
    if (!exists || previousRaw === nextRaw) {
      return { provider, kind, path: filePath, format, action: 'unchanged' };
    }
    if (!ctx.dryRun) writeTextFile(filePath, nextRaw, sensitive);
    return { provider, kind, path: filePath, format, action: 'remove', content: nextRaw };
  }

  if (exists && previousRaw === nextRaw) {
    return { provider, kind, path: filePath, format, action: 'unchanged', content: nextRaw };
  }

  const action = exists ? 'update' : 'create';
  if (!ctx.dryRun) writeTextFile(filePath, nextRaw, sensitive);
  return { provider, kind, path: filePath, format, action, content: nextRaw };
}

function planJsonHooks(
  provider: ProviderName,
  spec: ClaudeStyleSpec | CursorStyleSpec | AntigravityStyleSpec,
  ctx: ResolvedContext,
): PlannedFileChange {
  const filePath = spec.hooksPath(ctx);
  const { exists, raw, data } = readJsonObject(filePath);
  if (ctx.uninstall && !exists) {
    return { provider, kind: 'hooks', path: filePath, format: 'json', action: 'unchanged' };
  }
  const nextObj =
    spec.kind === 'claude-style'
      ? buildClaudeStyleHooks(data, spec, ctx)
      : spec.kind === 'antigravity-style'
        ? buildAntigravityHooks(data, ctx)
        : buildCursorHooks(data, spec, ctx);
  const nextRaw = `${JSON.stringify(nextObj, null, 2)}\n`;
  return applyFileChange(
    provider,
    'hooks',
    filePath,
    'json',
    exists,
    raw,
    nextRaw,
    ctx,
    ctx.containsRawSecret && ctx.scope === 'user',
  );
}

function planMcp(
  provider: ProviderName,
  spec: ProviderSpec,
  ctx: ResolvedContext,
): PlannedFileChange {
  const filePath = spec.mcpPath(ctx);
  if (spec.kind === 'claude-style' && spec.mcpKind === 'codex-toml') {
    const exists = existsSync(filePath);
    if (ctx.uninstall && !exists) {
      return { provider, kind: 'mcp', path: filePath, format: 'toml', action: 'unchanged' };
    }
    const raw = exists ? readFileSync(filePath, 'utf8') : '';
    const nextRaw = buildCodexTomlMcp(raw, ctx.mcpArgs, ctx.uninstall);
    return applyFileChange(provider, 'mcp', filePath, 'toml', exists, raw, nextRaw, ctx, false);
  }

  const { exists, raw, data } = readJsonObject(filePath);
  if (ctx.uninstall && !exists) {
    return { provider, kind: 'mcp', path: filePath, format: 'json', action: 'unchanged' };
  }
  const isOpenCode = spec.kind === 'opencode-style';
  const entry = isOpenCode
    ? { type: 'local', command: ['weft', ...ctx.mcpArgs], enabled: true }
    : { command: 'weft', args: ctx.mcpArgs };
  const nextObj = buildJsonMcpConfig(data, isOpenCode ? 'mcp' : 'mcpServers', entry, ctx.uninstall);
  const nextRaw = `${JSON.stringify(nextObj, null, 2)}\n`;
  return applyFileChange(provider, 'mcp', filePath, 'json', exists, raw, nextRaw, ctx, false);
}

function planProvider(
  provider: ProviderName,
  ctx: ResolvedContext,
  warnings: string[],
): PlannedFileChange[] {
  const spec = PROVIDER_SPECS[provider];
  const changes: PlannedFileChange[] = [];
  if (ctx.doHooks) {
    if (spec.kind === 'opencode-style') {
      if (!ctx.uninstall) {
        const note =
          'OpenCode uses SSE /event bridged to POST /v1/opencode/event rather than native HTTP hooks; pass --mcp to configure Weft MCP in opencode.json.';
        changes.push({
          provider,
          kind: 'note',
          path: spec.mcpPath(ctx),
          format: 'none',
          action: 'skip',
          note,
        });
        warnings.push(`opencode: ${note}`);
      }
    } else {
      changes.push(planJsonHooks(provider, spec, ctx));
    }
  }
  if (ctx.doMcp) {
    changes.push(planMcp(provider, spec, ctx));
  }
  return changes;
}

function buildTargetFlags(
  scope: InitScope,
  explicitDataDir: boolean,
  dataDir: string,
  host: string,
  port: number,
): string[] {
  const args: string[] = [];
  if (scope === 'user' || explicitDataDir) {
    args.push('--data-dir', dataDir);
  }
  if (host !== '127.0.0.1') args.push('--host', host);
  if (port !== 7421) args.push('--port', String(port));
  return args;
}

/**
 * Configure (or uninstall) Weft hooks and/or the `weft mcp` stdio entry across
 * supported AI coding providers (`claude-code`, `codex`, `cursor`, `qoder`,
 * `opencode`, `antigravity`, or `all`). Merges idempotently and preserves user
 * hooks and MCP servers. Never embeds raw hook secrets into `--scope project` files.
 */
export function runInit(options: InitOptions = {}): InitResult {
  const explicitDataDir = options.dataDir !== undefined;
  const parsed = InitOptionsSchema.safeParse(options);
  if (!parsed.success) {
    throw new InitError('invalid_options', parsed.error.issues.map((i) => i.message).join('; '));
  }
  const o = parsed.data;
  const projectDir = resolve(o.projectDir ?? process.cwd());
  const homeDir = resolve(o.homeDir ?? homedir());
  const dataDir = resolve(projectDir, o.dataDir);
  const baseUrl = `http://${o.host}:${o.port}`;

  const doHooks = o.hooks ?? !o.mcp;
  const doMcp = o.uninstall ? (o.mcp ?? o.hooks === undefined) : (o.mcp ?? false);

  const providers: readonly ProviderName[] = o.provider === 'all' ? INIT_PROVIDERS : [o.provider];
  const needsHookSecret =
    doHooks &&
    !o.uninstall &&
    providers.some((p) => {
      const kind = PROVIDER_SPECS[p].kind;
      return kind !== 'opencode-style' && kind !== 'antigravity-style';
    });

  const warnings: string[] = [];
  const secret = resolveSecret(dataDir, o.scope, needsHookSecret, o.dryRun, warnings);
  const targetFlags = buildTargetFlags(o.scope, explicitDataDir, dataDir, o.host, o.port);

  const ctx: ResolvedContext = {
    scope: o.scope,
    dataDir,
    baseUrl,
    homeDir,
    projectDir,
    customHomeDir: o.homeDir !== undefined,
    dryRun: o.dryRun,
    uninstall: o.uninstall,
    doHooks,
    doMcp,
    hookTokenExpr: secret.tokenExpr,
    allowEnvVar: secret.allowEnvVar,
    containsRawSecret: secret.containsRawSecret,
    mcpArgs: ['mcp', ...targetFlags],
    hookCommandArgs: targetFlags,
  };

  const changes = providers.flatMap((provider) => planProvider(provider, ctx, warnings));
  return {
    dryRun: o.dryRun,
    uninstall: o.uninstall,
    scope: o.scope,
    dataDir,
    baseUrl,
    changes,
    warnings,
  };
}

/**
 * Format an `InitResult` for terminal output, redacting any live `hook_secret`
 * so dry-run previews never print raw secrets to stdout.
 */
export function formatInitResult(result: InitResult): string {
  const lines: string[] = [];
  const modeLabel = result.uninstall ? 'uninstall' : 'init';
  const dryLabel = result.dryRun ? ' (dry-run)' : '';
  lines.push(`weft ${modeLabel}${dryLabel} [scope=${result.scope}, daemon=${result.baseUrl}]`);

  for (const change of result.changes) {
    const detail = change.note ? ` — ${change.note}` : '';
    lines.push(`  [${change.action}] ${change.provider} (${change.kind}): ${change.path}${detail}`);
    if (result.dryRun && change.content !== undefined && change.action !== 'unchanged') {
      const redacted = change.content.replace(
        /("Authorization"\s*:\s*"Bearer\s+)(?!\$WEFT_HOOK_SECRET|<WEFT_HOOK_SECRET>)([^"]+)(")/g,
        '$1<redacted>$3',
      );
      lines.push(redacted.trimEnd());
    }
  }

  for (const warning of result.warnings) {
    lines.push(`Warning: ${warning}`);
  }
  return lines.join('\n');
}
