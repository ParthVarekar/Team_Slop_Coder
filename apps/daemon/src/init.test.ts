import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatInitResult, InitError, runInit } from './init.js';

let rootDir: string;
let homeDir: string;
let projectDir: string;
let dataDir: string;
const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function writeIdentity(dir = dataDir, secret = TEST_SECRET): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'identity.json'),
    JSON.stringify({
      device_id: 'dev_01AAAAAAAAAAAAAAAAAAAAAAAA',
      project_id: 'proj_01AAAAAAAAAAAAAAAAAAAAAAAA',
      user_id: 'usr_01AAAAAAAAAAAAAAAAAAAAAAAA',
      hook_secret: secret,
      created_at: '2026-11-28T00:00:00.000Z',
    }),
  );
}

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'weft-init-test-'));
  homeDir = join(rootDir, 'home');
  projectDir = join(rootDir, 'project');
  dataDir = join(rootDir, 'data');
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
});

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true });
});

describe('runInit', () => {
  it('fails helpfully when identity.json is missing for live hook install', () => {
    expect(() =>
      runInit({
        provider: 'claude-code',
        scope: 'user',
        dataDir,
        homeDir,
        projectDir,
      }),
    ).toThrowError(InitError);
    try {
      runInit({ provider: 'claude-code', scope: 'user', dataDir, homeDir, projectDir });
    } catch (err) {
      expect(err).toBeInstanceOf(InitError);
      expect((err as InitError).code).toBe('missing_identity');
      expect((err as Error).message).toContain('weft start');
    }
  });

  it('allows --dry-run and --mcp only without identity.json and performs no writes in dry-run', () => {
    const dry = runInit({
      provider: 'claude-code',
      scope: 'user',
      dryRun: true,
      dataDir,
      homeDir,
      projectDir,
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.warnings.some((w) => w.includes('identity'))).toBe(true);
    expect(existsSync(join(homeDir, '.claude', 'settings.json'))).toBe(false);

    const mcpOnly = runInit({
      provider: 'claude-code',
      mcp: true,
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
    });
    expect(mcpOnly.changes).toHaveLength(1);
    expect(mcpOnly.changes[0]?.kind).toBe('mcp');
    const claudeJson = JSON.parse(readFileSync(join(homeDir, '.claude.json'), 'utf8')) as {
      mcpServers: { weft: { command: string; args: string[] } };
    };
    expect(claudeJson.mcpServers.weft).toEqual({
      command: 'weft',
      args: ['mcp', '--data-dir', dataDir],
    });
  });

  it('installs Claude Code hooks idempotently while preserving existing user hooks', () => {
    writeIdentity();
    const settingsPath = join(homeDir, '.claude', 'settings.json');
    mkdirSync(join(homeDir, '.claude'), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        theme: 'dark',
        hooks: {
          PreToolUse: [
            { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook' }] },
          ],
        },
      }),
    );

    const first = runInit({
      provider: 'claude-code',
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
    });
    expect(first.changes[0]?.action).toBe('update');

    const second = runInit({
      provider: 'claude-code',
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
    });
    expect(second.changes[0]?.action).toBe('unchanged');

    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      theme: string;
      hooks: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>;
    };
    expect(parsed.theme).toBe('dark');
    expect(parsed.hooks.PreToolUse).toHaveLength(2);
    expect(parsed.hooks.PreToolUse?.[0]?.hooks[0]).toEqual({
      type: 'command',
      command: 'echo user-hook',
    });
    // PreToolUse must be synchronous (no async: true) so hard blocks can deny.
    const weftPre = parsed.hooks.PreToolUse?.[1]?.hooks[0];
    expect(weftPre).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:7421/v1/hooks/claude',
      headers: { Authorization: `Bearer ${TEST_SECRET}` },
    });
    // Telemetry hooks run async so they never block the agent.
    expect(parsed.hooks.PostToolUse?.[0]?.hooks[0]?.async).toBe(true);
    expect(parsed.hooks.SessionStart?.[0]?.hooks[0]?.async).toBe(true);
    expect(parsed.hooks.SessionEnd?.[0]?.hooks[0]?.async).toBe(true);
  });

  it('replaces stale port/host Weft hooks without duplicating on re-init', () => {
    writeIdentity();
    runInit({
      provider: 'qoder',
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
      host: '127.0.0.1',
      port: 7421,
    });
    runInit({
      provider: 'qoder',
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
      host: '127.0.0.1',
      port: 8421,
    });
    const qoderSettings = JSON.parse(
      readFileSync(join(homeDir, '.qoder', 'settings.json'), 'utf8'),
    ) as { hooks: { PreToolUse: Array<{ hooks: Array<{ url: string }> }> } };
    expect(qoderSettings.hooks.PreToolUse).toHaveLength(1);
    expect(qoderSettings.hooks.PreToolUse[0]?.hooks[0]?.url).toBe(
      'http://127.0.0.1:8421/v1/hooks/qoder',
    );
  });

  it('never hardcodes hook_secret in --scope project configs and warns cleanly', () => {
    writeIdentity();
    const res = runInit({
      provider: 'all',
      hooks: true,
      mcp: true,
      scope: 'project',
      dataDir,
      homeDir,
      projectDir,
    });
    expect(res.warnings.some((w) => w.includes('WEFT_HOOK_SECRET'))).toBe(true);

    const files = [
      join(projectDir, '.claude', 'settings.json'),
      join(projectDir, '.mcp.json'),
      join(projectDir, '.codex', 'hooks.json'),
      join(projectDir, '.codex', 'config.toml'),
      join(projectDir, '.cursor', 'hooks.json'),
      join(projectDir, '.cursor', 'mcp.json'),
      join(projectDir, '.qoder', 'settings.json'),
      join(projectDir, '.qoder', 'mcp.json'),
      join(projectDir, 'opencode.json'),
      join(projectDir, '.agents', 'hooks.json'),
      join(projectDir, '.agents', 'mcp_config.json'),
    ];
    for (const file of files) {
      expect(existsSync(file)).toBe(true);
      const text = readFileSync(file, 'utf8');
      expect(text).not.toContain(TEST_SECRET);
    }

    const claudeProject = JSON.parse(
      readFileSync(join(projectDir, '.claude', 'settings.json'), 'utf8'),
    ) as { hooks: { PreToolUse: Array<{ hooks: Array<Record<string, unknown>> }> } };
    expect(claudeProject.hooks.PreToolUse[0]?.hooks[0]).toMatchObject({
      type: 'http',
      headers: { Authorization: 'Bearer $WEFT_HOOK_SECRET' },
      allowedEnvVars: ['WEFT_HOOK_SECRET'],
    });
  });

  it('allows --scope project hooks without identity.json and omits --data-dir from project MCP args unless explicitly supplied', () => {
    const res = runInit({
      provider: 'all',
      hooks: true,
      mcp: true,
      scope: 'project',
      homeDir,
      projectDir,
    });
    expect(res.warnings.some((w) => w.includes('WEFT_HOOK_SECRET'))).toBe(true);
    expect(res.changes.some((c) => c.kind === 'hooks' && c.action === 'create')).toBe(true);

    const claudeMcp = JSON.parse(readFileSync(join(projectDir, '.mcp.json'), 'utf8')) as {
      mcpServers: { weft: { command: string; args: string[] } };
    };
    expect(claudeMcp.mcpServers.weft).toEqual({ command: 'weft', args: ['mcp'] });

    const codexToml = readFileSync(join(projectDir, '.codex', 'config.toml'), 'utf8');
    expect(codexToml).toContain('args = ["mcp"]');
    expect(codexToml).not.toContain('--data-dir');

    const opencodeJson = JSON.parse(readFileSync(join(projectDir, 'opencode.json'), 'utf8')) as {
      mcp: { weft: { command: string[] } };
    };
    expect(opencodeJson.mcp.weft.command).toEqual(['weft', 'mcp']);
  });

  it('uses Cursor camelCase hook names matching adapters/cursor and preserves existing entries', () => {
    writeIdentity();
    const cursorPath = join(homeDir, '.cursor', 'hooks.json');
    mkdirSync(join(homeDir, '.cursor'), { recursive: true });
    writeFileSync(
      cursorPath,
      JSON.stringify({
        version: 1,
        hooks: {
          afterFileEdit: [{ command: './lint.sh' }],
        },
      }),
    );

    runInit({ provider: 'cursor', scope: 'user', dataDir, homeDir, projectDir });
    const parsed = JSON.parse(readFileSync(cursorPath, 'utf8')) as {
      version: number;
      hooks: Record<string, Array<Record<string, unknown>>>;
    };
    expect(parsed.version).toBe(1);
    expect(parsed.hooks.afterFileEdit).toHaveLength(2);
    expect(parsed.hooks.afterFileEdit?.[0]).toEqual({ command: './lint.sh' });
    expect(parsed.hooks.sessionStart?.[0]?.url).toBe('http://127.0.0.1:7421/v1/hooks/cursor');
    expect(parsed.hooks.preToolUse?.[0]?.async).toBeUndefined();
    expect(parsed.hooks.beforeShellExecution?.[0]?.async).toBeUndefined();
    expect(parsed.hooks.afterShellExecution?.[0]?.async).toBe(true);
  });

  it('configures OpenCode MCP cleanly while preserving other MCP servers and skips hooks honestly', () => {
    const ocPath = join(projectDir, 'opencode.json');
    writeFileSync(
      ocPath,
      JSON.stringify({
        $schema: 'https://opencode.ai/config.json',
        mcp: { other: { type: 'local', command: ['other-mcp'], enabled: true } },
      }),
    );

    const hooksOnly = runInit({
      provider: 'opencode',
      scope: 'project',
      dryRun: true,
      dataDir,
      homeDir,
      projectDir,
    });
    expect(hooksOnly.changes[0]?.action).toBe('skip');

    runInit({
      provider: 'opencode',
      mcp: true,
      scope: 'project',
      dataDir,
      homeDir,
      projectDir,
      host: '127.0.0.1',
      port: 7425,
    });
    const parsed = JSON.parse(readFileSync(ocPath, 'utf8')) as {
      $schema: string;
      mcp: Record<string, unknown>;
    };
    expect(parsed.$schema).toBe('https://opencode.ai/config.json');
    expect(parsed.mcp.other).toEqual({ type: 'local', command: ['other-mcp'], enabled: true });
    expect(parsed.mcp.weft).toEqual({
      type: 'local',
      command: ['weft', 'mcp', '--data-dir', dataDir, '--port', '7425'],
      enabled: true,
    });
  });

  it('merges and uninstalls Codex TOML MCP section cleanly without disturbing other config', () => {
    const tomlPath = join(homeDir, '.codex', 'config.toml');
    mkdirSync(join(homeDir, '.codex'), { recursive: true });
    writeFileSync(tomlPath, 'model = "gpt-5-codex"\n\n[mcp_servers.other]\ncommand = "other"\n');

    runInit({ provider: 'codex', mcp: true, scope: 'user', dataDir, homeDir, projectDir });
    const afterAdd = readFileSync(tomlPath, 'utf8');
    expect(afterAdd).toContain('model = "gpt-5-codex"');
    expect(afterAdd).toContain('[mcp_servers.other]');
    expect(afterAdd).toContain('[mcp_servers.weft]');

    // Re-running is idempotent.
    const again = runInit({
      provider: 'codex',
      mcp: true,
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
    });
    expect(again.changes[0]?.action).toBe('unchanged');

    // Uninstall removes only [mcp_servers.weft].
    runInit({
      provider: 'codex',
      mcp: true,
      uninstall: true,
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
    });
    const afterRemove = readFileSync(tomlPath, 'utf8');
    expect(afterRemove).toContain('model = "gpt-5-codex"');
    expect(afterRemove).toContain('[mcp_servers.other]');
    expect(afterRemove).not.toContain('[mcp_servers.weft]');
  });

  it('uninstalls Weft hooks and MCP across providers while preserving user entries', () => {
    writeIdentity();
    const claudeSettings = join(homeDir, '.claude', 'settings.json');
    const claudeMcp = join(homeDir, '.claude.json');
    mkdirSync(join(homeDir, '.claude'), { recursive: true });
    writeFileSync(
      claudeSettings,
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep' }] }],
        },
      }),
    );
    writeFileSync(
      claudeMcp,
      JSON.stringify({ mcpServers: { keepme: { command: 'keepme', args: [] } } }),
    );

    runInit({
      provider: 'all',
      hooks: true,
      mcp: true,
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
    });
    const removed = runInit({
      provider: 'all',
      uninstall: true,
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
    });
    expect(removed.changes.some((c) => c.action === 'remove')).toBe(true);

    const parsedSettings = JSON.parse(readFileSync(claudeSettings, 'utf8')) as {
      hooks: Record<string, unknown[]>;
    };
    expect(parsedSettings.hooks.PreToolUse).toHaveLength(1);
    expect(parsedSettings.hooks.SessionStart).toBeUndefined();

    const parsedMcp = JSON.parse(readFileSync(claudeMcp, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(parsedMcp.mcpServers).toEqual({ keepme: { command: 'keepme', args: [] } });
  });

  it('does not create missing files on --uninstall and rejects invalid JSON safely', () => {
    const uninstallEmpty = runInit({
      provider: 'all',
      uninstall: true,
      scope: 'project',
      dataDir,
      homeDir,
      projectDir,
    });
    expect(uninstallEmpty.changes.every((c) => c.action === 'unchanged')).toBe(true);
    expect(existsSync(join(projectDir, '.claude', 'settings.json'))).toBe(false);

    mkdirSync(join(projectDir, '.claude'), { recursive: true });
    writeFileSync(join(projectDir, '.claude', 'settings.json'), '{not-valid-json');
    expect(() =>
      runInit({
        provider: 'claude-code',
        mcp: false,
        scope: 'project',
        dryRun: true,
        dataDir,
        homeDir,
        projectDir,
      }),
    ).toThrowError(InitError);
  });

  it('redacts raw hook_secret in formatInitResult dry-run output', () => {
    writeIdentity();
    const res = runInit({
      provider: 'claude-code',
      scope: 'user',
      dryRun: true,
      dataDir,
      homeDir,
      projectDir,
    });
    const formatted = formatInitResult(res);
    expect(formatted).not.toContain(TEST_SECRET);
    expect(formatted).toContain('Bearer <redacted>');
  });

  it('configures Antigravity hooks.json and mcp_config.json across scopes while preserving existing entries', () => {
    const userHooksPath = join(homeDir, '.gemini', 'config', 'hooks.json');
    const userMcpPath = join(homeDir, '.gemini', 'config', 'mcp_config.json');
    mkdirSync(join(homeDir, '.gemini', 'config'), { recursive: true });
    writeFileSync(
      userHooksPath,
      JSON.stringify({
        'lint-checker': {
          PostToolUse: [
            { matcher: 'run_command', hooks: [{ type: 'command', command: './lint.sh' }] },
          ],
        },
      }),
    );
    writeFileSync(
      userMcpPath,
      JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['-y', 'gh'] } } }),
    );

    const installed = runInit({
      provider: 'antigravity',
      hooks: true,
      mcp: true,
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
    });
    expect(installed.changes.map((c) => c.action)).toEqual(['update', 'update']);

    const hooksObj = JSON.parse(readFileSync(userHooksPath, 'utf8')) as Record<string, unknown>;
    expect(hooksObj['lint-checker']).toBeDefined();
    expect(hooksObj.weft).toMatchObject({
      SessionStart: [
        { type: 'command', command: `weft hook antigravity --data-dir ${dataDir}`, timeout: 5 },
      ],
      PreToolUse: [
        {
          matcher: '*',
          hooks: [
            { type: 'command', command: `weft hook antigravity --data-dir ${dataDir}`, timeout: 5 },
          ],
        },
      ],
    });

    const mcpObj = JSON.parse(readFileSync(userMcpPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(mcpObj.mcpServers.github).toEqual({ command: 'npx', args: ['-y', 'gh'] });
    expect(mcpObj.mcpServers.weft).toEqual({
      command: 'weft',
      args: ['mcp', '--data-dir', dataDir],
    });

    const again = runInit({
      provider: 'antigravity',
      hooks: true,
      mcp: true,
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
    });
    expect(again.changes.every((c) => c.action === 'unchanged')).toBe(true);

    // Project scope installs .agents/hooks.json + .agents/mcp_config.json without machine-local --data-dir
    runInit({
      provider: 'antigravity',
      hooks: true,
      mcp: true,
      scope: 'project',
      homeDir,
      projectDir,
    });
    const projectHooks = JSON.parse(
      readFileSync(join(projectDir, '.agents', 'hooks.json'), 'utf8'),
    ) as { weft: { SessionStart: Array<{ command: string }> } };
    expect(projectHooks.weft.SessionStart[0]?.command).toBe('weft hook antigravity');
    const projectMcp = JSON.parse(
      readFileSync(join(projectDir, '.agents', 'mcp_config.json'), 'utf8'),
    ) as { mcpServers: { weft: { command: string; args: string[] } } };
    expect(projectMcp.mcpServers.weft).toEqual({ command: 'weft', args: ['mcp'] });

    // Uninstall removes only Weft from user Antigravity configs
    runInit({
      provider: 'antigravity',
      uninstall: true,
      scope: 'user',
      dataDir,
      homeDir,
      projectDir,
    });
    const afterRemoveHooks = JSON.parse(readFileSync(userHooksPath, 'utf8')) as Record<
      string,
      unknown
    >;
    expect(afterRemoveHooks['lint-checker']).toBeDefined();
    expect(afterRemoveHooks.weft).toBeUndefined();
    const afterRemoveMcp = JSON.parse(readFileSync(userMcpPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(afterRemoveMcp.mcpServers).toEqual({ github: { command: 'npx', args: ['-y', 'gh'] } });
  });
});
