import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WeftConfigSchema } from '@weft/core';
import { makeId, ulid, PROTOCOL_VERSION, type StoredEvent } from '@weft/protocol';
import { Daemon } from './daemon.js';
import { createApiServer, type ApiServer } from './api.js';
import { draftEvent } from './events.js';

let dir: string;
let daemon: Daemon;
let api: ApiServer;
let secret: string;
const gitDirs: string[] = [];

function makeGitRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'weft-api-repo-'));
  gitDirs.push(repo);
  const g = (args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  g(['init', '-q', '-b', 'main']);
  g(['config', 'user.name', 'Test']);
  g(['config', 'user.email', 'test@example.com']);
  g(['config', 'commit.gpgsign', 'false']);
  g(['config', 'core.autocrlf', 'false']);
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  g(['add', 'base.txt']);
  g(['commit', '-q', '-m', 'base']);
  return repo;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'weft-api-'));
  const config = WeftConfigSchema.parse({ dataDir: dir, logLevel: 'fatal' });
  daemon = new Daemon({ config });
  await daemon.start();
  api = createApiServer(daemon);
  secret = daemon.identity.hook_secret;
});
afterEach(async () => {
  await api.close();
  await daemon.stop();
  rmSync(dir, { recursive: true, force: true });
  for (const repo of gitDirs.splice(0)) {
    try {
      rmSync(repo, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      /* Windows transient handles */
    }
  }
});

const auth = () => ({ authorization: `Bearer ${secret}` });

function sampleEvent(type = 'tool.post') {
  return draftEvent(daemon.source, {
    type,
    actor: daemon.actor,
    payload:
      type === 'session.started'
        ? { cwd: '/repo', fidelity: 'high' }
        : { tool_name: 'Read', success: true },
  });
}

describe('local API', () => {
  it('reports health without auth', async () => {
    const res = await api.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, mode: 'solo' });
  });

  it('bootstraps the local secret', async () => {
    const res = await api.app.inject({ method: 'GET', url: '/v1/bootstrap' });
    expect(res.statusCode).toBe(200);
    expect(res.json().hook_secret).toBe(secret);
  });

  it('rejects unauthenticated ingest and reads', async () => {
    const ingest = await api.app.inject({
      method: 'POST',
      url: '/v1/events',
      payload: sampleEvent(),
    });
    expect(ingest.statusCode).toBe(401);
    const read = await api.app.inject({ method: 'GET', url: '/v1/events' });
    expect(read.statusCode).toBe(401);
  });

  it('rejects a wrong secret', async () => {
    const res = await api.app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: 'Bearer nope' },
      payload: sampleEvent(),
    });
    expect(res.statusCode).toBe(401);
  });

  it('guards retention, previews without writes, and applies an explicit exact selection', async () => {
    const denied = await api.app.inject({ method: 'GET', url: '/v1/retention/status' });
    expect(denied.statusCode).toBe(401);
    const old = { ...sampleEvent(), received_at: '2020-01-01T00:00:00.000Z' };
    daemon.store.insertEvents([old], false);
    const status = await api.app.inject({
      method: 'GET',
      url: '/v1/retention/status',
      headers: auth(),
    });
    expect(status.statusCode).toBe(200);
    expect(status.json().scheduler.destructiveApply).toBe(false);
    const previewResponse = await api.app.inject({
      method: 'POST',
      url: '/v1/retention/preview',
      headers: auth(),
      payload: { cutoff: '2026-01-01T00:00:00.000Z', batchLimit: 10 },
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json();
    expect(preview).toMatchObject({ dryRun: true, selectedRows: 1, sequenceKind: 'rowid' });
    expect(daemon.store.countEvents()).toBe(1);
    const invalid = await api.app.inject({
      method: 'POST',
      url: '/v1/retention/apply',
      headers: auth(),
      payload: {
        runId: 'run_test',
        fingerprint: preview.fingerprint,
        cutoff: preview.cutoff,
        policy: preview.policy,
        confirm: false,
      },
    });
    expect(invalid.statusCode).toBe(400);
    const applied = await api.app.inject({
      method: 'POST',
      url: '/v1/retention/apply',
      headers: auth(),
      payload: {
        runId: 'run_test',
        fingerprint: preview.fingerprint,
        cutoff: preview.cutoff,
        policy: preview.policy,
        confirm: true,
      },
    });
    expect(applied.statusCode).toBe(200);
    expect(applied.json()).toMatchObject({ committed: true, selectedRows: 1 });
    expect(daemon.store.countEvents()).toBe(1); // synthetic summary remains
    const events = await api.app.inject({ method: 'GET', url: '/v1/events', headers: auth() });
    expect(events.json().ranges).toEqual([
      expect.objectContaining({ sequenceKind: 'rowid', seqStart: 1, seqEnd: 1 }),
    ]);
  });

  it('ingests an event and serves it back over the query API', async () => {
    const ingest = await api.app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: auth(),
      payload: sampleEvent(),
    });
    expect(ingest.statusCode).toBe(202);
    expect(ingest.json().accepted).toBe(true);
    daemon.pipeline.flush();
    const res = await api.app.inject({ method: 'GET', url: '/v1/events', headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().events).toHaveLength(1);
    expect(res.json().cursor).toBe(1);
  });

  it('rejects a malformed envelope with 422', async () => {
    const res = await api.app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: auth(),
      payload: { bogus: true },
    });
    expect(res.statusCode).toBe(422);
  });

  it('requires auth for shutdown and invokes the shutdown hook', async () => {
    let called = 0;
    const shutdownApi = createApiServer(daemon, { onShutdown: () => called++ });
    try {
      const denied = await shutdownApi.app.inject({ method: 'POST', url: '/v1/shutdown' });
      expect(denied.statusCode).toBe(401);
      const ok = await shutdownApi.app.inject({
        method: 'POST',
        url: '/v1/shutdown',
        headers: auth(),
      });
      expect(ok.statusCode).toBe(202);
      await new Promise((resolve) => setImmediate(resolve));
      expect(called).toBe(1);
    } finally {
      await shutdownApi.close();
    }
  });

  it('translates Claude hooks into events with a stable session mapping', async () => {
    const start = await api.app.inject({
      method: 'POST',
      url: '/v1/hooks/claude',
      headers: auth(),
      payload: {
        session_id: 'native-xyz',
        cwd: '/repo',
        hook_event_name: 'SessionStart',
        source: 'startup',
        model: 'claude',
      },
    });
    expect(start.statusCode).toBe(202);
    expect(start.json().accepted).toBe(1);
    const post = await api.app.inject({
      method: 'POST',
      url: '/v1/hooks/claude',
      headers: auth(),
      payload: {
        session_id: 'native-xyz',
        cwd: '/repo',
        hook_event_name: 'PostToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: '/repo/a.ts' },
        tool_response: { success: true },
      },
    });
    expect(post.json().accepted).toBe(2);
    daemon.pipeline.flush();
    const events = await api.app.inject({ method: 'GET', url: '/v1/events', headers: auth() });
    expect(events.json().events.map((e: { type: string }) => e.type)).toEqual([
      'session.started',
      'tool.post',
      'file.changed',
    ]);
    const sessionIds = new Set(
      events.json().events.map((e: { session_id: string }) => e.session_id),
    );
    expect(sessionIds.size).toBe(1);
    const sessions = await api.app.inject({ method: 'GET', url: '/v1/sessions', headers: auth() });
    expect(sessions.json().sessions).toHaveLength(1);
    expect(sessions.json().sessions[0].provider_session_id).toBe('native-xyz');
    expect(sessions.json().sessions[0].provider_id).toBe('claude-code');
  });

  it('rejects malformed Claude hooks with 422', async () => {
    const res = await api.app.inject({
      method: 'POST',
      url: '/v1/hooks/claude',
      headers: auth(),
      payload: { hook_event_name: 'Stop' },
    });
    expect(res.statusCode).toBe(422);
  });

  it('translates Codex hooks into events with a codex session mapping', async () => {
    const start = await api.app.inject({
      method: 'POST',
      url: '/v1/hooks/codex',
      headers: auth(),
      payload: {
        session_id: 'thr_codex',
        cwd: '/repo',
        hook_event_name: 'SessionStart',
        source: 'startup',
        model: 'gpt-5-codex',
      },
    });
    expect(start.statusCode).toBe(202);
    expect(start.json().accepted).toBe(1);
    const post = await api.app.inject({
      method: 'POST',
      url: '/v1/hooks/codex',
      headers: auth(),
      payload: {
        session_id: 'thr_codex',
        cwd: '/repo',
        hook_event_name: 'PostToolUse',
        tool_name: 'apply_patch',
        tool_input: {
          command: '*** Begin Patch\n*** Update File: a.ts\n@@\n-x\n+y\n*** End Patch',
        },
        tool_response: { success: true },
      },
    });
    expect(post.json().accepted).toBe(2);
    daemon.pipeline.flush();
    const events = await api.app.inject({ method: 'GET', url: '/v1/events', headers: auth() });
    expect(events.json().events.map((e: { type: string }) => e.type)).toEqual([
      'session.started',
      'tool.post',
      'file.changed',
    ]);
    const sessions = await api.app.inject({ method: 'GET', url: '/v1/sessions', headers: auth() });
    expect(sessions.json().sessions).toHaveLength(1);
    expect(sessions.json().sessions[0].provider_session_id).toBe('thr_codex');
    expect(sessions.json().sessions[0].provider_id).toBe('codex');
  });

  it('rejects malformed Codex hooks with 422', async () => {
    const res = await api.app.inject({
      method: 'POST',
      url: '/v1/hooks/codex',
      headers: auth(),
      payload: { hook_event_name: 'Stop' },
    });
    expect(res.statusCode).toBe(422);
  });

  it('ingests Codex legacy notify as a low-fidelity idle status on the mapped session', async () => {
    await api.app.inject({
      method: 'POST',
      url: '/v1/hooks/codex',
      headers: auth(),
      payload: {
        session_id: 'thr_n',
        cwd: '/repo',
        hook_event_name: 'SessionStart',
        source: 'startup',
      },
    });
    const notify = await api.app.inject({
      method: 'POST',
      url: '/v1/notify/codex',
      headers: auth(),
      payload: {
        type: 'agent-turn-complete',
        'thread-id': 'thr_n',
        'last-assistant-message': 'Done.',
      },
    });
    expect(notify.statusCode).toBe(202);
    expect(notify.json().accepted).toBe(1);
    daemon.pipeline.flush();
    const sessions = await api.app.inject({ method: 'GET', url: '/v1/sessions', headers: auth() });
    expect(sessions.json().sessions).toHaveLength(1);
    expect(sessions.json().sessions[0].status).toBe('idle');
    const events = await api.app.inject({ method: 'GET', url: '/v1/events', headers: auth() });
    const status = events.json().events.find((e: { type: string }) => e.type === 'session.status');
    expect(status.payload).toMatchObject({ status: 'idle', fidelity: 'low' });
  });

  it('rejects malformed Codex notify with 422', async () => {
    const res = await api.app.inject({
      method: 'POST',
      url: '/v1/notify/codex',
      headers: auth(),
      payload: { type: 'agent-turn-complete' },
    });
    expect(res.statusCode).toBe(422);
  });

  const adapterCases: {
    name: string;
    url: string;
    provider: string;
    payloads: Record<string, unknown>[];
    types: string[];
  }[] = [
    {
      name: 'Qoder',
      url: '/v1/hooks/qoder',
      provider: 'qoder',
      payloads: [
        { session_id: 'native-qoder', cwd: '/repo', hook_event_name: 'SessionStart' },
        {
          session_id: 'native-qoder',
          hook_event_name: 'PostToolUse',
          tool_name: 'apply_patch',
          tool_input: { command: '*** Begin Patch\n*** Add File: a.ts\n+x\n*** End Patch' },
          tool_response: { success: true },
        },
      ],
      types: ['session.started', 'tool.post', 'file.changed'],
    },
    {
      name: 'Cursor',
      url: '/v1/hooks/cursor',
      provider: 'cursor',
      payloads: [
        { conversation_id: 'native-cursor', cwd: '/repo', hook_event_name: 'sessionStart' },
        {
          conversation_id: 'native-cursor',
          hook_event_name: 'afterShellExecution',
          command: 'pnpm test',
          exit_code: 0,
          output: 'ok',
        },
        {
          conversation_id: 'native-cursor',
          hook_event_name: 'afterFileEdit',
          file_path: 'src/a.ts',
        },
      ],
      types: ['session.started', 'tool.post', 'command.executed', 'file.changed'],
    },
    {
      name: 'Cline',
      url: '/v1/cline/event',
      provider: 'cline',
      payloads: [
        { task_id: 'native-cline', kind: 'task.started', cwd: '/repo' },
        {
          task_id: 'native-cline',
          kind: 'tool.completed',
          tool_name: 'write_file',
          success: true,
          path: 'src/a.ts',
        },
      ],
      types: ['session.started', 'tool.post', 'file.changed'],
    },
    {
      name: 'generic CLI',
      url: '/v1/generic-cli/event',
      provider: 'generic',
      payloads: [
        { session_id: 'native-generic', kind: 'start', cwd: '/repo' },
        {
          session_id: 'native-generic',
          kind: 'command',
          command: 'pnpm test',
          exit_code: 0,
          files: [{ path: 'src/a.ts' }],
        },
      ],
      types: ['session.started', 'command.executed', 'file.changed'],
    },
    {
      name: 'Aider',
      url: '/v1/aider/event',
      provider: 'aider',
      payloads: [
        { session_id: 'native-aider', kind: 'session_start', cwd: '/repo' },
        {
          session_id: 'native-aider',
          kind: 'commit',
          commit_oid: 'a'.repeat(40),
          branch: 'main',
          parents: ['b'.repeat(40)],
          files: [{ path: 'src/a.ts' }],
        },
      ],
      types: ['session.started', 'commit.created', 'file.changed'],
    },
    {
      name: 'Antigravity',
      url: '/v1/hooks/antigravity',
      provider: 'antigravity',
      payloads: [
        {
          hookEventName: 'SessionStart',
          conversationId: 'native-agy',
          workspacePaths: ['/repo'],
          modelName: 'gemini-3.8-pro',
        },
        {
          hookEventName: 'PreInvocation',
          conversationId: 'native-agy',
          invocationNum: 1,
          lastUserInput: 'Fix auth token check',
        },
        {
          hookEventName: 'PostToolUse',
          conversationId: 'native-agy',
          toolCall: { id: 'tc_1', name: 'edit_file', args: { Path: 'src/a.ts' } },
        },
      ],
      types: ['session.started', 'prompt.submitted', 'session.status', 'tool.post', 'file.changed'],
    },
  ];

  it.each(adapterCases)(
    'translates $name events with stable provider attribution',
    async ({ url, provider, payloads, types }) => {
      for (const payload of payloads) {
        const res = await api.app.inject({ method: 'POST', url, headers: auth(), payload });
        expect(res.statusCode).toBe(202);
      }
      daemon.pipeline.flush();
      const events = await api.app.inject({ method: 'GET', url: '/v1/events', headers: auth() });
      expect(events.json().events.map((e: { type: string }) => e.type)).toEqual(types);
      const sessions = await api.app.inject({
        method: 'GET',
        url: '/v1/sessions',
        headers: auth(),
      });
      expect(sessions.json().sessions).toHaveLength(1);
      expect(sessions.json().sessions[0].provider_id).toBe(provider);
    },
  );

  it('accepts unmappable adapter events without fabricating activity', async () => {
    for (const { url } of adapterCases) {
      const payload = url.startsWith('/v1/hooks/')
        ? { session_id: 'unknown', conversation_id: 'unknown', hook_event_name: 'SomeFutureHook' }
        : { session_id: 'unknown', task_id: 'unknown', kind: 'some_future_event' };
      const res = await api.app.inject({ method: 'POST', url, headers: auth(), payload });
      expect(res.statusCode).toBe(202);
      expect(res.json()).toEqual({ accepted: 0, count: 0 });
    }
    daemon.pipeline.flush();
    const events = await api.app.inject({ method: 'GET', url: '/v1/events', headers: auth() });
    const sessions = await api.app.inject({ method: 'GET', url: '/v1/sessions', headers: auth() });
    expect(events.json().events).toEqual([]);
    expect(sessions.json().sessions).toEqual([]);
  });

  it.each(adapterCases)('rejects malformed $name payloads with 422', async ({ url }) => {
    const res = await api.app.inject({
      method: 'POST',
      url,
      headers: auth(),
      payload: url.startsWith('/v1/hooks/') ? { hook_event_name: 'stop' } : { kind: 'start' },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatch(/^invalid_(hook|event)$/);
  });

  it.each(adapterCases)('requires authentication for $name ingestion', async ({ url }) => {
    const res = await api.app.inject({ method: 'POST', url, payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it('exposes honest capability manifests for every registered adapter', async () => {
    const denied = await api.app.inject({ method: 'GET', url: '/v1/adapters' });
    expect(denied.statusCode).toBe(401);
    const res = await api.app.inject({ method: 'GET', url: '/v1/adapters', headers: auth() });
    expect(res.statusCode).toBe(200);
    const adapters = res.json().adapters as {
      provider: string;
      fidelity: string;
      enforcement: { hardBlock: boolean };
    }[];
    expect(adapters.map((a) => a.provider)).toEqual([
      'claude-code',
      'codex',
      'opencode',
      'qoder',
      'cursor',
      'cline',
      'generic',
      'aider',
      'antigravity',
    ]);
    expect(adapters.find((a) => a.provider === 'antigravity')).toMatchObject({
      fidelity: 'high',
      transport: ['command', 'http'],
      enforcement: { preToolUse: true, mode: 'sync', hardBlock: true },
    });
    expect(adapters.find((a) => a.provider === 'qoder')).toMatchObject({
      fidelity: 'high',
      enforcement: { hardBlock: false },
    });
    expect(adapters.find((a) => a.provider === 'cursor')).toMatchObject({
      fidelity: 'medium',
      enforcement: { hardBlock: false },
    });
    expect(adapters.find((a) => a.provider === 'cline')).toMatchObject({
      fidelity: 'medium',
      enforcement: { hardBlock: false },
    });
    expect(adapters.find((a) => a.provider === 'generic')).toMatchObject({
      fidelity: 'low',
      enforcement: { hardBlock: false },
    });
    expect(adapters.find((a) => a.provider === 'aider')).toMatchObject({
      fidelity: 'low',
      enforcement: { hardBlock: false },
    });
  });

  it('translates an OpenCode SSE frame batch with cross-frame tool correlation', async () => {
    const sid = 'ses_oc_api';
    const f = (type: string, data: Record<string, unknown> = {}) => ({
      type,
      data: { sessionID: sid, ...data },
      durable: { aggregateID: sid, seq: 1, version: 1 },
    });
    const res = await api.app.inject({
      method: 'POST',
      url: '/v1/opencode/event',
      headers: auth(),
      payload: [
        f('session.created', {
          location: { directory: '/repo' },
          model: { providerID: 'anthropic', modelID: 'claude-sonnet-4-5' },
        }),
        f('session.tool.input.started', { id: 't1', name: 'edit' }),
        f('session.tool.called', {
          id: 't1',
          input: { filePath: 'src/a.ts', oldString: 'x', newString: 'y' },
          executed: true,
        }),
        f('session.tool.success', {
          id: 't1',
          content: [{ type: 'text', text: 'edited' }],
          executed: true,
        }),
      ],
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().accepted).toBe(4);
    daemon.pipeline.flush();
    const events = await api.app.inject({ method: 'GET', url: '/v1/events', headers: auth() });
    expect(events.json().events.map((e: { type: string }) => e.type)).toEqual([
      'session.started',
      'tool.pre',
      'tool.post',
      'file.changed',
    ]);
    const sessions = await api.app.inject({ method: 'GET', url: '/v1/sessions', headers: auth() });
    expect(sessions.json().sessions).toHaveLength(1);
    expect(sessions.json().sessions[0].provider_session_id).toBe(sid);
    expect(sessions.json().sessions[0].provider_id).toBe('opencode');
  });

  it('rejects malformed OpenCode frames with 422', async () => {
    const res = await api.app.inject({
      method: 'POST',
      url: '/v1/opencode/event',
      headers: auth(),
      payload: { type: 'session.created' },
    });
    expect(res.statusCode).toBe(422);
  });

  it('creates, reads, updates and transitions a task', async () => {
    const create = await api.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      headers: auth(),
      payload: { title: 'API task' },
    });
    expect(create.statusCode).toBe(201);
    const task = create.json().task;
    expect(task.state).toBe('backlog');

    const stale = await api.app.inject({
      method: 'PATCH',
      url: `/v1/tasks/${task.task_id}`,
      headers: auth(),
      payload: { version: 99, fields: { title: 'x' } },
    });
    expect(stale.statusCode).toBe(409);

    const patch = await api.app.inject({
      method: 'PATCH',
      url: `/v1/tasks/${task.task_id}`,
      headers: auth(),
      payload: { version: 0, fields: { title: 'Renamed' } },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().task.version).toBe(1);

    const badTransition = await api.app.inject({
      method: 'POST',
      url: `/v1/tasks/${task.task_id}/transition`,
      headers: auth(),
      payload: { version: 1, to: 'completed' },
    });
    expect(badTransition.statusCode).toBe(422);

    const transition = await api.app.inject({
      method: 'POST',
      url: `/v1/tasks/${task.task_id}/transition`,
      headers: auth(),
      payload: { version: 1, to: 'ready' },
    });
    expect(transition.statusCode).toBe(200);
    expect(transition.json().task.state).toBe('ready');

    const missing = await api.app.inject({
      method: 'GET',
      url: '/v1/tasks/task_doesnotexist',
      headers: auth(),
    });
    expect(missing.statusCode).toBe(404);
  });

  it('adds and lists redacted task comments and emits task.commented', async () => {
    const create = await api.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      headers: auth(),
      payload: { title: 'Commented task' },
    });
    const taskId = create.json().task.task_id as string;

    const missingGet = await api.app.inject({
      method: 'GET',
      url: '/v1/tasks/task_missing/comments',
      headers: auth(),
    });
    expect(missingGet.statusCode).toBe(404);

    const blankPost = await api.app.inject({
      method: 'POST',
      url: `/v1/tasks/${taskId}/comments`,
      headers: auth(),
      payload: { body: '   ' },
    });
    expect(blankPost.statusCode).toBe(400);

    const secretToken = 'sk-ant-api03-' + 'Z'.repeat(40);
    const first = await api.app.inject({
      method: 'POST',
      url: `/v1/tasks/${taskId}/comments`,
      headers: auth(),
      payload: { body: `First note with ${secretToken}`, author: 'reviewer' },
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().comment.id).toMatch(/^cmt_/);
    expect(first.json().comment.author).toEqual({ user_id: 'reviewer', agent: null });
    expect(first.json().comment.body).not.toContain(secretToken);
    expect(first.json().comment.body).toContain('[REDACTED:');

    const second = await api.app.inject({
      method: 'POST',
      url: `/v1/tasks/${taskId}/comments`,
      headers: auth(),
      payload: { body: 'Follow-up note' },
    });
    expect(second.statusCode).toBe(201);

    const list = await api.app.inject({
      method: 'GET',
      url: `/v1/tasks/${taskId}/comments`,
      headers: auth(),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().comments).toHaveLength(2);
    expect(list.json().comments[0].body).toContain('[REDACTED:');
    expect(list.json().comments[1].body).toBe('Follow-up note');

    // Direct store call accepts Actor objects and throws TaskError on missing task / blank body.
    const direct = daemon.tasks.addComment(taskId, 'Agent note', {
      user_id: 'dev_1',
      agent: { provider: 'claude-code', adapter: 'claude-code' },
    });
    expect(direct.author).toEqual({
      user_id: 'dev_1',
      agent: { provider: 'claude-code', adapter: 'claude-code' },
    });
    expect(daemon.tasks.listComments(taskId)).toHaveLength(3);
    expect(() => daemon.tasks.addComment('task_missing', 'hi')).toThrow();

    daemon.pipeline.flush();
    const events = await api.app.inject({ method: 'GET', url: '/v1/events', headers: auth() });
    const commented = events
      .json()
      .events.filter((e: { type: string }) => e.type === 'task.commented');
    expect(commented).toHaveLength(3);
  });

  it('returns a safe redacted config summary without exposing tokens', async () => {
    const cfgDir = mkdtempSync(join(tmpdir(), 'weft-api-cfg-'));
    gitDirs.push(cfgDir);
    const serverToken = 'super-secret-server-token';
    const recapToken = 'super-secret-recap-token';
    const cfgDaemon = new Daemon({
      config: WeftConfigSchema.parse({
        dataDir: cfgDir,
        logLevel: 'fatal',
        mode: 'solo',
        server: { url: 'https://team.example.com', token: serverToken },
        recap: {
          enabled: true,
          endpoint: 'https://recap.example.com/v1/responses',
          token: recapToken,
          model: 'mini',
        },
        validation: {
          checks: [{ check_id: 'unit', command: 'vitest', args: ['run'] }],
        },
      }),
    });
    const cfgApi = createApiServer(cfgDaemon, { uiDir: null });
    try {
      const denied = await cfgApi.app.inject({ method: 'GET', url: '/v1/config' });
      expect(denied.statusCode).toBe(401);

      const res = await cfgApi.app.inject({
        method: 'GET',
        url: '/v1/config',
        headers: { authorization: `Bearer ${cfgDaemon.identity.hook_secret}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toMatchObject({
        mode: 'solo',
        privacy: { syncScope: 'metadata', redactSecrets: true },
        hooks: { host: '127.0.0.1', port: 7421 },
        resolver: { enabled: true },
        recap: { enabled: true, model: 'mini' },
      });
      expect(body.validation.checks).toHaveLength(1);
      expect(body.retention).toBeDefined();
      expect(body.server).toBeUndefined();
      expect('token' in body.recap).toBe(false);
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain(serverToken);
      expect(serialized).not.toContain(recapToken);
      expect(serialized).not.toContain(cfgDaemon.identity.hook_secret);
    } finally {
      await cfgApi.close();
      cfgDaemon.pipeline.stop();
      cfgDaemon.store.close();
    }
  });

  it('serves static UI assets via uiDir and WEFT_UI_DIR without shadowing /v1/* or /healthz', async () => {
    const uiDist = mkdtempSync(join(tmpdir(), 'weft-api-ui-'));
    gitDirs.push(uiDist);
    mkdirSync(join(uiDist, 'assets'), { recursive: true });
    writeFileSync(join(uiDist, 'index.html'), '<!doctype html><html><body>Weft App</body></html>');
    writeFileSync(join(uiDist, 'assets', 'index-Ab12Cd34.js'), 'export const ok = true;');

    const explicitApi = createApiServer(daemon, { uiDir: uiDist });
    try {
      const rootRes = await explicitApi.app.inject({ method: 'GET', url: '/' });
      expect(rootRes.statusCode).toBe(200);
      expect(rootRes.headers['content-type']).toContain('text/html');
      expect(rootRes.headers['cache-control']).toBe('no-cache');
      expect(rootRes.body).toContain('Weft App');

      const assetRes = await explicitApi.app.inject({
        method: 'GET',
        url: '/assets/index-Ab12Cd34.js',
      });
      expect(assetRes.statusCode).toBe(200);
      expect(assetRes.headers['content-type']).toContain('javascript');
      expect(assetRes.headers['cache-control']).toBe('public, max-age=31536000, immutable');

      const spaRes = await explicitApi.app.inject({ method: 'GET', url: '/tasks/task_123' });
      expect(spaRes.statusCode).toBe(200);
      expect(spaRes.headers['content-type']).toContain('text/html');
      expect(spaRes.body).toContain('Weft App');

      const healthRes = await explicitApi.app.inject({ method: 'GET', url: '/healthz' });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.json()).toMatchObject({ ok: true, mode: 'solo' });

      const bootstrapRes = await explicitApi.app.inject({ method: 'GET', url: '/v1/bootstrap' });
      expect(bootstrapRes.statusCode).toBe(200);
      expect(bootstrapRes.json().hook_secret).toBe(secret);

      const unknownApiRes = await explicitApi.app.inject({
        method: 'GET',
        url: '/v1/does-not-exist',
        headers: auth(),
      });
      expect(unknownApiRes.statusCode).toBe(404);
      expect(unknownApiRes.json()).toEqual({ error: 'not_found' });
    } finally {
      await explicitApi.close();
    }

    const prevUiDir = process.env.WEFT_UI_DIR;
    process.env.WEFT_UI_DIR = uiDist;
    const envApi = createApiServer(daemon);
    const disabledApi = createApiServer(daemon, { uiDir: null });
    try {
      const envRes = await envApi.app.inject({ method: 'GET', url: '/' });
      expect(envRes.statusCode).toBe(200);
      expect(envRes.body).toContain('Weft App');

      const disabledRes = await disabledApi.app.inject({ method: 'GET', url: '/' });
      expect(disabledRes.statusCode).toBe(404);
    } finally {
      if (prevUiDir === undefined) delete process.env.WEFT_UI_DIR;
      else process.env.WEFT_UI_DIR = prevUiDir;
      await envApi.close();
      await disabledApi.close();
    }
  });
});

describe('repo API', () => {
  it('registers, lists and reads a repository', async () => {
    const repoPath = makeGitRepo();
    const denied = await api.app.inject({
      method: 'POST',
      url: '/v1/repos',
      payload: { path: repoPath },
    });
    expect(denied.statusCode).toBe(401);

    const create = await api.app.inject({
      method: 'POST',
      url: '/v1/repos',
      headers: auth(),
      payload: { path: repoPath },
    });
    expect(create.statusCode).toBe(201);
    const repo = create.json().repo;
    expect(repo.repo_id).toMatch(/^repo_/);
    expect(repo.wip_ref).toContain('refs/wip/');

    const list = await api.app.inject({ method: 'GET', url: '/v1/repos', headers: auth() });
    expect(list.statusCode).toBe(200);
    expect(list.json().repos).toHaveLength(1);
    expect(['parcel', 'poll']).toContain(list.json().backend);

    const read = await api.app.inject({
      method: 'GET',
      url: `/v1/repos/${repo.repo_id}`,
      headers: auth(),
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().repo.repo_id).toBe(repo.repo_id);
    expect(read.json().files).toEqual([]);
  });

  it('rejects a non-repository path with 422', async () => {
    const notRepo = mkdtempSync(join(tmpdir(), 'weft-api-notrepo-'));
    gitDirs.push(notRepo);
    const res = await api.app.inject({
      method: 'POST',
      url: '/v1/repos',
      headers: auth(),
      payload: { path: notRepo },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe('not_a_repo');
  });

  it('scans dirty work into file.changed events and snapshots auto-WIP', async () => {
    const repoPath = makeGitRepo();
    const create = await api.app.inject({
      method: 'POST',
      url: '/v1/repos',
      headers: auth(),
      payload: { path: repoPath },
    });
    const repo = create.json().repo;
    writeFileSync(join(repoPath, 'base.txt'), 'uncommitted edit\n');

    const scan = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/scan`,
      headers: auth(),
    });
    expect(scan.statusCode).toBe(200);
    expect(scan.json().emitted).toBe(1);
    expect(scan.json().dirty).toBe(1);
    daemon.pipeline.flush();
    const events = await api.app.inject({ method: 'GET', url: '/v1/events', headers: auth() });
    const changed = events.json().events.find((e: { type: string }) => e.type === 'file.changed');
    expect(changed.payload).toMatchObject({ path: 'base.txt', source: 'watcher' });
    expect(changed.repo_id).toBe(repo.repo_id);

    const wip = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/wip`,
      headers: auth(),
    });
    expect(wip.statusCode).toBe(200);
    expect(wip.json().wip.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(wip.json().wip.ref).toBe(repo.wip_ref);
    const shown = execFileSync('git', ['show', `${repo.wip_ref}:base.txt`], {
      cwd: repoPath,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
    expect(shown).toBe('uncommitted edit');
  });

  it('archives a repo and 404s unknown repos', async () => {
    const repoPath = makeGitRepo();
    const create = await api.app.inject({
      method: 'POST',
      url: '/v1/repos',
      headers: auth(),
      payload: { path: repoPath },
    });
    const repo = create.json().repo;
    const del = await api.app.inject({
      method: 'DELETE',
      url: `/v1/repos/${repo.repo_id}`,
      headers: auth(),
    });
    expect(del.statusCode).toBe(200);
    const list = await api.app.inject({ method: 'GET', url: '/v1/repos', headers: auth() });
    expect(list.json().repos).toHaveLength(0);

    for (const [method, url] of [
      ['GET', '/v1/repos/repo_missing'],
      ['POST', '/v1/repos/repo_missing/scan'],
      ['POST', '/v1/repos/repo_missing/wip'],
      ['DELETE', '/v1/repos/repo_missing'],
    ] as const) {
      const res = await api.app.inject({ method, url, headers: auth() });
      expect(res.statusCode).toBe(404);
    }
  });

  it('indexes symbols and keeps them fresh across scans', async () => {
    const repoPath = makeGitRepo();
    const g = (args: string[]) =>
      execFileSync('git', args, { cwd: repoPath, encoding: 'utf8', windowsHide: true });
    writeFileSync(
      join(repoPath, 'sym.ts'),
      'export function hello(name: string): string { return name; }\n',
    );
    g(['add', '-A']);
    g(['commit', '-qm', 'sym']);
    const create = await api.app.inject({
      method: 'POST',
      url: '/v1/repos',
      headers: auth(),
      payload: { path: repoPath },
    });
    const repo = create.json().repo;

    const idx = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/index`,
      headers: auth(),
      payload: {},
    });
    expect(idx.statusCode).toBe(200);
    expect(idx.json()).toMatchObject({ branch: 'main', indexed: 1, source: 'worktree' });

    const sym = await api.app.inject({
      method: 'GET',
      url: `/v1/repos/${repo.repo_id}/symbols?edges=true`,
      headers: auth(),
    });
    expect(sym.statusCode).toBe(200);
    expect(sym.json().symbols.map((s: { name: string }) => s.name)).toEqual(['hello']);
    expect(sym.json().symbols[0].signature).toBe('hello(name: string): string');
    expect(Array.isArray(sym.json().edges)).toBe(true);

    // A dirty edit + scan must incrementally refresh the index via the watcher hook.
    writeFileSync(
      join(repoPath, 'sym.ts'),
      'export function hello(name: string): string { return name; }\nexport function bye(): void {}\n',
    );
    const scan = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/scan`,
      headers: auth(),
    });
    expect(scan.statusCode).toBe(200);
    const sym2 = await api.app.inject({
      method: 'GET',
      url: `/v1/repos/${repo.repo_id}/symbols`,
      headers: auth(),
    });
    expect(sym2.json().symbols.map((s: { name: string }) => s.name)).toEqual(['hello', 'bye']);

    const missing = await api.app.inject({
      method: 'POST',
      url: '/v1/repos/repo_missing/index',
      headers: auth(),
      payload: {},
    });
    expect(missing.statusCode).toBe(404);
    const missingSym = await api.app.inject({
      method: 'GET',
      url: '/v1/repos/repo_missing/symbols',
      headers: auth(),
    });
    expect(missingSym.statusCode).toBe(404);
  });

  it('lists repo changes, serves parsed diffs, and safely reverts commits with 409 on conflict', async () => {
    const repoPath = makeGitRepo();
    const g = (args: string[]) =>
      execFileSync('git', args, { cwd: repoPath, encoding: 'utf8', windowsHide: true }).trim();
    writeFileSync(join(repoPath, 'app.txt'), 'v1\n');
    g(['add', 'app.txt']);
    g(['commit', '-q', '-m', 'add app']);

    writeFileSync(join(repoPath, 'app.txt'), 'v2\n');
    g(['add', 'app.txt']);
    g(['commit', '-q', '-m', 'update app to v2']);
    const v2Oid = g(['rev-parse', 'HEAD']);

    const create = await api.app.inject({
      method: 'POST',
      url: '/v1/repos',
      headers: auth(),
      payload: { path: repoPath },
    });
    const repo = create.json().repo;

    writeFileSync(join(repoPath, 'base.txt'), 'dirty edit\n');
    writeFileSync(join(repoPath, 'notes.txt'), 'hello\nworld\n');

    const changesRes = await api.app.inject({
      method: 'GET',
      url: `/v1/repos/${repo.repo_id}/changes`,
      headers: auth(),
    });
    expect(changesRes.statusCode).toBe(200);
    expect(changesRes.json().changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'base.txt', change_kind: 'modified' }),
        expect.objectContaining({ path: 'notes.txt', change_kind: 'untracked', added: 2 }),
      ]),
    );

    const diffRes = await api.app.inject({
      method: 'GET',
      url: `/v1/repos/${repo.repo_id}/diff?path=base.txt`,
      headers: auth(),
    });
    expect(diffRes.statusCode).toBe(200);
    expect(diffRes.json()).toMatchObject({
      repo_id: repo.repo_id,
      path: 'base.txt',
      line_only: false,
      too_large: false,
      binary: false,
    });
    expect(diffRes.json().hunks).toHaveLength(1);

    const revertOk = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/revert`,
      headers: auth(),
      payload: { commit_oid: v2Oid },
    });
    expect(revertOk.statusCode).toBe(200);
    expect(revertOk.json().ok).toBe(true);
    expect(revertOk.json().wip.ref).toBe(repo.wip_ref);
    expect(g(['show', 'HEAD:app.txt'])).toBe('v1');

    // Now make a later commit on app.txt so reverting v2Oid again conflicts cleanly -> 409.
    writeFileSync(join(repoPath, 'app.txt'), 'v3 conflict\n');
    g(['add', 'app.txt']);
    g(['commit', '-q', '-m', 'v3']);
    const revertConflict = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/revert`,
      headers: auth(),
      payload: { commit_oid: v2Oid },
    });
    expect(revertConflict.statusCode).toBe(409);
    expect(revertConflict.json().error).toBe('conflict');
    expect(g(['status', '--porcelain', 'app.txt'])).toBe('');

    const missingChanges = await api.app.inject({
      method: 'GET',
      url: '/v1/repos/repo_missing/changes',
      headers: auth(),
    });
    expect(missingChanges.statusCode).toBe(404);
    const missingDiff = await api.app.inject({
      method: 'GET',
      url: '/v1/repos/repo_missing/diff?path=base.txt',
      headers: auth(),
    });
    expect(missingDiff.statusCode).toBe(404);
    const missingRevert = await api.app.inject({
      method: 'POST',
      url: '/v1/repos/repo_missing/revert',
      headers: auth(),
      payload: { commitOid: v2Oid },
    });
    expect(missingRevert.statusCode).toBe(404);
  });

  it('detects symbol overlaps across task branches', async () => {
    const repoPath = makeGitRepo();
    const g = (args: string[]) =>
      execFileSync('git', args, { cwd: repoPath, encoding: 'utf8', windowsHide: true });
    const lib =
      'export function foo(): number {\n  const a = 1;\n  const b = 2;\n  return a + b;\n}\n';
    writeFileSync(join(repoPath, 'lib.ts'), lib);
    g(['add', '-A']);
    g(['commit', '-qm', 'lib']);
    g(['checkout', '-q', '-b', 'taskA']);
    writeFileSync(join(repoPath, 'lib.ts'), lib.replace('const a = 1;', 'const a = 10;'));
    g(['add', '-A']);
    g(['commit', '-qm', 'a']);
    g(['checkout', '-q', 'main']);
    g(['checkout', '-q', '-b', 'taskB']);
    writeFileSync(join(repoPath, 'lib.ts'), lib.replace('const b = 2;', 'const b = 20;'));
    g(['add', '-A']);
    g(['commit', '-qm', 'b']);
    g(['checkout', '-q', 'main']);

    const create = await api.app.inject({
      method: 'POST',
      url: '/v1/repos',
      headers: auth(),
      payload: { path: repoPath },
    });
    const repo = create.json().repo;
    const res = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/overlaps`,
      headers: auth(),
      payload: {
        tasks: [
          { task_id: 'tA', branch: 'taskA' },
          { task_id: 'tB', branch: 'taskB' },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().overlaps).toHaveLength(1);
    expect(res.json().overlaps[0].symbols[0].name).toBe('foo');
    expect(res.json().overlaps[0].severity).toBe('warning');

    const missing = await api.app.inject({
      method: 'POST',
      url: '/v1/repos/repo_missing/overlaps',
      headers: auth(),
      payload: { tasks: [{ task_id: 'tA', branch: 'taskA' }] },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('rejects an unknown repo and an invalid body for exact references', async () => {
    const missing = await api.app.inject({
      method: 'POST',
      url: '/v1/repos/repo_missing/references',
      headers: auth(),
      payload: { file_path: 'src/lib.ts', name: 'getUser' },
    });
    expect(missing.statusCode).toBe(404);

    const repoPath = makeGitRepo();
    const create = await api.app.inject({
      method: 'POST',
      url: '/v1/repos',
      headers: auth(),
      payload: { path: repoPath },
    });
    const repo = create.json().repo;
    const bad = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/references`,
      headers: auth(),
      payload: { name: 'getUser' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('validation');
  });
});

describe('worktree API', () => {
  async function registerRepo() {
    const repoPath = makeGitRepo();
    const create = await api.app.inject({
      method: 'POST',
      url: '/v1/repos',
      headers: auth(),
      payload: { path: repoPath },
    });
    return { repoPath, repo: create.json().repo };
  }

  it('provisions a confirmed worktree, assigns an agent, and snapshots WIP', async () => {
    const { repoPath, repo } = await registerRepo();
    const taskId = makeId('task');
    const provision = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/worktrees`,
      headers: auth(),
      payload: { task_id: taskId, confirmed: true },
    });
    expect(provision.statusCode).toBe(201);
    const wt = provision.json().worktree;
    expect(wt.state).toBe('active');
    expect(wt.branch).toBe(`weft/task/${taskId}`);

    const assign = await api.app.inject({
      method: 'POST',
      url: `/v1/worktrees/${wt.worktree_id}/assign`,
      headers: auth(),
      payload: { pid: 4242 },
    });
    expect(assign.statusCode).toBe(200);
    expect(assign.json().worktree.owner_pid).toBe(4242);

    writeFileSync(join(wt.path, 'base.txt'), 'worktree edit\n');
    const wip = await api.app.inject({
      method: 'POST',
      url: `/v1/worktrees/${wt.worktree_id}/wip`,
      headers: auth(),
    });
    expect(wip.statusCode).toBe(200);
    expect(wip.json().wip.ref).toBe(`refs/wip/${taskId}/${repo.device_id}`);
    const shown = execFileSync('git', ['show', `${wip.json().wip.ref}:base.txt`], {
      cwd: repoPath,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
    expect(shown).toBe('worktree edit');

    const list = await api.app.inject({
      method: 'GET',
      url: `/v1/repos/${repo.repo_id}/worktrees`,
      headers: auth(),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().worktrees).toHaveLength(1);
    const read = await api.app.inject({
      method: 'GET',
      url: `/v1/worktrees/${wt.worktree_id}`,
      headers: auth(),
    });
    expect(read.json().worktree.worktree_id).toBe(wt.worktree_id);
  });

  it('quarantines a provisional claim and refuses assignment with 409', async () => {
    const { repo } = await registerRepo();
    const provision = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/worktrees`,
      headers: auth(),
      payload: { task_id: makeId('task'), provisional: true },
    });
    expect(provision.statusCode).toBe(201);
    const wt = provision.json().worktree;
    expect(wt.state).toBe('quarantined');
    const assign = await api.app.inject({
      method: 'POST',
      url: `/v1/worktrees/${wt.worktree_id}/assign`,
      headers: auth(),
      payload: { pid: 1 },
    });
    expect(assign.statusCode).toBe(409);
    expect(assign.json().error).toBe('quarantined');
  });

  it('rejects an unclaimed provision with 409 not_claimed', async () => {
    const { repo } = await registerRepo();
    const res = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/worktrees`,
      headers: auth(),
      payload: { task_id: makeId('task') },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('not_claimed');
  });

  it('recovers stale worktrees and removes a worktree preserving its branch', async () => {
    const { repoPath, repo } = await registerRepo();
    const taskId = makeId('task');
    const provision = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/worktrees`,
      headers: auth(),
      payload: { task_id: taskId, confirmed: true },
    });
    const wt = provision.json().worktree;
    writeFileSync(join(wt.path, 'base.txt'), 'preserve me\n');
    const del = await api.app.inject({
      method: 'DELETE',
      url: `/v1/worktrees/${wt.worktree_id}`,
      headers: auth(),
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().removed).toBe(true);
    expect(del.json().wip.ref).toBe(`refs/wip/${taskId}/${repo.device_id}`);
    const shown = execFileSync('git', ['show', `${del.json().wip.ref}:base.txt`], {
      cwd: repoPath,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
    expect(shown).toBe('preserve me');

    // A second worktree whose directory vanishes is recovered via the repo route.
    const t2 = makeId('task');
    const p2 = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/worktrees`,
      headers: auth(),
      payload: { task_id: t2, confirmed: true },
    });
    const wt2 = p2.json().worktree;
    rmSync(wt2.path, { recursive: true, force: true });
    const recover = await api.app.inject({
      method: 'POST',
      url: `/v1/repos/${repo.repo_id}/worktrees/recover`,
      headers: auth(),
    });
    expect(recover.statusCode).toBe(200);
    expect(recover.json().recovered).toContain(wt2.worktree_id);
  });

  it('404s unknown worktree and repo ids', async () => {
    for (const [method, url] of [
      ['GET', '/v1/worktrees/ws_missing'],
      ['POST', '/v1/worktrees/ws_missing/wip'],
      ['POST', '/v1/worktrees/ws_missing/assign'],
      ['DELETE', '/v1/worktrees/ws_missing'],
      ['GET', '/v1/repos/repo_missing/worktrees'],
      ['POST', '/v1/repos/repo_missing/worktrees/recover'],
    ] as const) {
      const res = await api.app.inject({
        method,
        url,
        headers: auth(),
        ...(method === 'POST' && url.endsWith('/assign') ? { payload: { pid: 1 } } : {}),
      });
      expect(res.statusCode).toBe(404);
    }
  });
});

describe('SSE stream', () => {
  it('interleaves compacted notices with hot rows across interior gaps', async () => {
    const old = '2020-01-01T00:00:00.000Z';
    const telemetry = () => ({
      ...sampleEvent('tool.post'),
      ts: old,
      received_at: old,
    });
    const protectedEvent = {
      ...sampleEvent('task.created'),
      payload: { version: 0 },
      ts: old,
      received_at: old,
    };
    daemon.store.insertEvents([telemetry(), protectedEvent, telemetry()], false);
    const preview = daemon.retention.preview({ cutoff: '2026-01-01T00:00:00.000Z' });
    daemon.retention.apply({
      runId: ulid(),
      fingerprint: preview.fingerprint,
      cutoff: preview.cutoff,
      policy: preview.policy,
      confirm: true,
    });

    const address = await api.app.listen({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    const res = await fetch(`${address}/v1/stream?after=0`, {
      headers: auth(),
      signal: controller.signal,
    });
    const reader = res.body?.getReader();
    if (!reader) throw new Error('no stream body');
    const decoder = new TextDecoder();
    let text = '';
    try {
      while (!text.includes('id: 5')) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    } finally {
      controller.abort();
    }
    const ordered = text
      .split('\n\n')
      .filter((block) => block.includes('data:'))
      .map((block) => {
        if (block.startsWith('event: compacted')) {
          const data = block
            .split('\n')
            .find((line) => line.startsWith('data:'))!
            .slice(5);
          return `compacted:${JSON.parse(data).seq_start}`;
        }
        return `event:${block.match(/^id: (\d+)$/m)?.[1]}`;
      });
    expect(ordered).toEqual(['compacted:1', 'event:2', 'compacted:3', 'event:4', 'event:5']);
  });

  it('delivers catch-up events and resumes from Last-Event-ID', async () => {
    const address = await api.app.listen({ host: '127.0.0.1', port: 0 });
    daemon.ingest(sampleEvent('session.started'));
    daemon.ingest(sampleEvent('tool.post'));
    daemon.pipeline.flush();
    const max = daemon.store.maxRowId();
    expect(max).toBe(2);

    const controller = new AbortController();
    const res = await fetch(`${address}/v1/stream?after=0`, {
      headers: auth(),
      signal: controller.signal,
    });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body?.getReader();
    if (!reader) throw new Error('no stream body');
    const decoder = new TextDecoder();
    let text = '';
    try {
      while (!text.includes(`id: ${max}`)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
    } finally {
      controller.abort();
    }
    expect(text).toContain('id: 1');
    expect(text).toContain(`id: ${max}`);
    expect(text).toContain('session.started');

    // Resume after rowid 1 → only the second event is replayed.
    const resumeController = new AbortController();
    const resumed = await fetch(`${address}/v1/stream`, {
      headers: { ...auth(), 'last-event-id': '1' },
      signal: resumeController.signal,
    });
    const resumeReader = resumed.body?.getReader();
    if (!resumeReader) throw new Error('no stream body');
    let resumeText = '';
    try {
      while (!resumeText.includes(`id: ${max}`)) {
        const { value, done } = await resumeReader.read();
        if (done) break;
        resumeText += decoder.decode(value);
      }
    } finally {
      resumeController.abort();
    }
    expect(resumeText).not.toContain('id: 1\n');
    expect(resumeText).toContain(`id: ${max}`);
  });
});

describe('PreToolUse hard-lock enforcement', () => {
  let teamDir: string;
  let teamDaemon: Daemon;
  let teamApi: ApiServer;
  let teamSecret: string;
  let rivalSession: string;
  let codexSession: string;

  const teamAuth = () => ({ authorization: `Bearer ${teamSecret}` });

  function reservationEvent(seq: number, payload: Record<string, unknown>): StoredEvent {
    return {
      v: PROTOCOL_VERSION,
      event_id: ulid(),
      device_id: 'device_server',
      project_id: teamDaemon.identity.project_id,
      ts: new Date().toISOString(),
      type: 'reservation.acquired',
      actor: { user_id: teamDaemon.identity.user_id, agent: null },
      privacy: 'metadata',
      payload,
      global_seq: seq,
      received_at: new Date().toISOString(),
    };
  }

  function seedSession(providerSessionId: string, taskId: string | null): string {
    const sessionId = makeId('session');
    teamDaemon.store.upsertSession({
      session_id: sessionId,
      device_id: teamDaemon.identity.device_id,
      provider_id: 'claude-code',
      provider_session_id: providerSessionId,
      task_id: taskId,
      developer_id: null,
      cwd: null,
      status: 'running',
      started_at: new Date().toISOString(),
      ended_at: null,
      model: null,
      prompt_summary: null,
      fidelity: 'high',
    });
    return sessionId;
  }

  function preToolUseHook(
    providerSessionId: string,
    toolName: string,
    input: Record<string, unknown>,
  ) {
    return {
      session_id: providerSessionId,
      hook_event_name: 'PreToolUse',
      tool_name: toolName,
      tool_input: input,
      cwd: '/repo',
    };
  }

  function toolPrePayload(sessionId: string): Record<string, unknown> | undefined {
    const pre = teamDaemon.store.getEvents({ sessionId }).find((e) => e.type === 'tool.pre');
    return pre?.payload as Record<string, unknown> | undefined;
  }

  beforeEach(() => {
    teamDir = mkdtempSync(join(tmpdir(), 'weft-api-team-'));
    const config = WeftConfigSchema.parse({
      dataDir: teamDir,
      logLevel: 'fatal',
      mode: 'team',
      server: { url: 'http://127.0.0.1:7420', token: 'test-token' },
    });
    // Constructed but never started(): enforcement is built in the constructor and
    // driven directly here, so the test stays offline (no shipper/coordination timers).
    teamDaemon = new Daemon({ config });
    teamApi = createApiServer(teamDaemon);
    teamSecret = teamDaemon.identity.hook_secret;
    const enforcement = teamDaemon.enforcement;
    if (!enforcement) throw new Error('expected team-mode enforcement cache');
    enforcement.setStale(false);
    enforcement.applyEvent(
      reservationEvent(1, {
        path_glob: 'src/**',
        mode: 'hard',
        holder_task_id: 'task_holder',
        holder_device_id: 'device_other',
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        grace_until: new Date(Date.now() + 3_630_000).toISOString(),
      }),
    );
    rivalSession = seedSession('sess_rival', 'task_rival');
    seedSession('sess_holder', 'task_holder');
    codexSession = seedSession('sess_codex', 'task_rival');
  });

  afterEach(async () => {
    await teamApi.close();
    // A durable flush wakes the shipper (notify→drain); stop it and await any
    // inflight drain BEFORE closing the store, or its finally hits a closed DB.
    await teamDaemon.shipper?.stop();
    teamDaemon.pipeline.stop();
    teamDaemon.store.close();
    rmSync(teamDir, { recursive: true, force: true });
  });

  it('denies a rival file edit on Claude Code (hardBlock) and records the blocked attempt', async () => {
    const res = await teamApi.app.inject({
      method: 'POST',
      url: '/v1/hooks/claude',
      headers: teamAuth(),
      payload: preToolUseHook('sess_rival', 'Edit', { file_path: 'src/a.ts' }),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(body.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(body.hookSpecificOutput.permissionDecisionReason).toContain('src/a.ts');
    teamDaemon.pipeline.flush();
    expect(toolPrePayload(rivalSession)?.reservation_check).toBe('blocked');
  });

  it('allows the holder task to edit its own reserved file', async () => {
    const res = await teamApi.app.inject({
      method: 'POST',
      url: '/v1/hooks/claude',
      headers: teamAuth(),
      payload: preToolUseHook('sess_holder', 'Edit', { file_path: 'src/a.ts' }),
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().accepted).toBe(1);
  });

  it('auto-downgrades the hard block to a labeled warn on Codex (fail-open, never denies)', async () => {
    const res = await teamApi.app.inject({
      method: 'POST',
      url: '/v1/hooks/codex',
      headers: teamAuth(),
      payload: preToolUseHook('sess_codex', 'Edit', { file_path: 'src/a.ts' }),
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().hookSpecificOutput).toBeUndefined();
    teamDaemon.pipeline.flush();
    const payload = toolPrePayload(codexSession);
    expect(payload?.reservation_check).toBe('warn');
    expect(payload?.reservation_downgraded).toBe(true);
  });

  it('does not enforce non-file tools or unreserved paths', async () => {
    const bash = await teamApi.app.inject({
      method: 'POST',
      url: '/v1/hooks/claude',
      headers: teamAuth(),
      payload: preToolUseHook('sess_rival', 'Bash', { command: 'ls' }),
    });
    expect(bash.statusCode).toBe(202);
    const docs = await teamApi.app.inject({
      method: 'POST',
      url: '/v1/hooks/claude',
      headers: teamAuth(),
      payload: preToolUseHook('sess_rival', 'Edit', { file_path: 'docs/a.md' }),
    });
    expect(docs.statusCode).toBe(202);
  });

  it('passes through in solo mode (no coordination authority to deny)', async () => {
    const res = await api.app.inject({
      method: 'POST',
      url: '/v1/hooks/claude',
      headers: auth(),
      payload: preToolUseHook('sess_solo', 'Edit', { file_path: 'src/a.ts' }),
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().hookSpecificOutput).toBeUndefined();
  });

  it('denies a rival file edit on Antigravity (hardBlock) and returns allow when permitted', async () => {
    const agySession = seedSession('conv_agy_rival', 'task_rival');
    const denied = await teamApi.app.inject({
      method: 'POST',
      url: '/v1/hooks/antigravity',
      headers: teamAuth(),
      payload: {
        hookEventName: 'PreToolUse',
        conversationId: 'conv_agy_rival',
        toolCall: { id: 'tc_agy_1', name: 'edit_file', args: { Path: 'src/a.ts' } },
      },
    });
    expect(denied.statusCode).toBe(200);
    expect(denied.json()).toMatchObject({
      decision: 'deny',
      reason: expect.stringContaining('src/a.ts'),
    });
    teamDaemon.pipeline.flush();
    expect(toolPrePayload(agySession)?.reservation_check).toBe('blocked');

    const allowed = await teamApi.app.inject({
      method: 'POST',
      url: '/v1/hooks/antigravity',
      headers: teamAuth(),
      payload: {
        hookEventName: 'PreToolUse',
        conversationId: 'conv_agy_rival',
        toolCall: { id: 'tc_agy_2', name: 'edit_file', args: { Path: 'docs/a.md' } },
      },
    });
    expect(allowed.statusCode).toBe(202);
    expect(allowed.json()).toMatchObject({ accepted: 1, count: 1, decision: 'allow' });
  });
});
