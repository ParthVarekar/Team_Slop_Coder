import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveHookBridgeSecret, runHookBridge } from './hook-bridge.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'weft-hook-bridge-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function writeIdentity(dir: string, secret: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'identity.json'), JSON.stringify({ hook_secret: secret }));
}

describe('Antigravity command hook bridge', () => {
  it('resolves secret from env first, then workspace/cwd/parent identity.json', () => {
    const workspace = join(tempDir, 'repo');
    const agentsDir = join(workspace, '.agents');
    mkdirSync(agentsDir, { recursive: true });
    writeIdentity(join(workspace, '.weft'), 'ws-secret');

    expect(
      resolveHookBridgeSecret(
        { hookEventName: 'SessionStart', workspacePaths: [workspace] },
        {
          dataDir: '.weft',
          cwd: agentsDir,
          homeDir: tempDir,
          env: { WEFT_HOOK_SECRET: 'env-sec' },
        },
      ),
    ).toBe('env-sec');

    expect(
      resolveHookBridgeSecret(
        { hookEventName: 'SessionStart', workspacePaths: [workspace] },
        { dataDir: '.weft', cwd: agentsDir, homeDir: tempDir, env: {} },
      ),
    ).toBe('ws-secret');
  });

  it('forwards Antigravity PreToolUse deny decisions and fails open when daemon is unreachable', async () => {
    const dataDir = join(tempDir, '.weft');
    writeIdentity(dataDir, 'hook-secret-1');

    const denied = await runHookBridge({
      provider: 'antigravity',
      baseUrl: 'http://127.0.0.1:7421',
      dataDir,
      explicitDataDir: true,
      stdinText: JSON.stringify({
        hookEventName: 'PreToolUse',
        conversationId: 'conv_1',
        toolCall: { id: 'tc_1', name: 'edit_file', args: { Path: 'src/a.ts' } },
      }),
      fetchImpl: async () =>
        new Response(JSON.stringify({ decision: 'deny', reason: 'Reserved file' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(denied).toEqual({ decision: 'deny', reason: 'Reserved file' });

    const offlinePre = await runHookBridge({
      provider: 'antigravity',
      baseUrl: 'http://127.0.0.1:7421',
      dataDir,
      explicitDataDir: true,
      stdinText: JSON.stringify({
        hookEventName: 'PreToolUse',
        conversationId: 'conv_1',
        toolCall: { id: 'tc_2', name: 'edit_file', args: { Path: 'src/a.ts' } },
      }),
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    expect(offlinePre).toEqual({ decision: 'allow' });

    const postOk = await runHookBridge({
      provider: 'antigravity',
      baseUrl: 'http://127.0.0.1:7421',
      dataDir,
      explicitDataDir: true,
      stdinText: JSON.stringify({
        hookEventName: 'PostToolUse',
        conversationId: 'conv_1',
        toolCall: { id: 'tc_2', name: 'edit_file', args: { Path: 'src/a.ts' } },
      }),
      fetchImpl: async () =>
        new Response(JSON.stringify({ accepted: 2, count: 2 }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(postOk).toEqual({});
  });
});
