import { describe, expect, it } from 'vitest';
import {
  AdapterError,
  allowPreToolUse,
  CAPABILITY_MANIFEST,
  denyPreToolUse,
  translateHook,
} from './index.js';

const CTX = {
  deviceId: 'dev_01AAAAAAAAAAAAAAAAAAAAAAAA',
  projectId: 'proj_01AAAAAAAAAAAAAAAAAAAAAAAA',
  userId: 'usr_01AAAAAAAAAAAAAAAAAAAAAAAA',
};

describe('Antigravity adapter', () => {
  it('declares honest high fidelity and synchronous hard-block enforcement manifest', () => {
    expect(CAPABILITY_MANIFEST).toMatchObject({
      provider: 'antigravity',
      adapter: 'hooks',
      fidelity: 'high',
      transport: ['command', 'http'],
      enforcement: { preToolUse: true, mode: 'sync', hardBlock: true },
    });
  });

  it('translates SessionStart and PreInvocation (deduping repeated invocationNum > 1 prompts)', () => {
    const started = translateHook(
      {
        hookEventName: 'SessionStart',
        conversationId: 'conv-1',
        workspacePaths: ['D:/dev_system'],
        modelName: 'gemini-3.8-pro',
      },
      CTX,
    );
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      type: 'session.started',
      providerSessionId: 'conv-1',
      agent: { provider: 'antigravity', model: 'gemini-3.8-pro', adapter: 'hooks@0.0.0' },
      payload: { cwd: 'D:/dev_system', fidelity: 'high' },
    });

    const firstTurn = translateHook(
      {
        hookEventName: 'PreInvocation',
        conversationId: 'conv-1',
        invocationNum: 1,
        lastUserInput: 'Fix auth bug',
      },
      CTX,
    );
    expect(firstTurn.map((e) => e.type)).toEqual(['prompt.submitted', 'session.status']);
    expect(firstTurn[0]?.payload.prompt_summary).toBe('Fix auth bug');

    const secondStep = translateHook(
      {
        hookEventName: 'PreInvocation',
        conversationId: 'conv-1',
        invocationNum: 2,
        lastUserInput: 'Fix auth bug',
      },
      CTX,
    );
    expect(secondStep.map((e) => e.type)).toEqual(['session.status']);
    expect(secondStep[0]?.payload).toEqual({ status: 'running', detail: 'thinking' });

    const postStep = translateHook(
      { hookEventName: 'PostInvocation', conversationId: 'conv-1', invocationNum: 2 },
      CTX,
    );
    expect(postStep[0]?.payload).toEqual({ status: 'running', detail: 'working' });
  });

  it('normalizes Antigravity PreToolUse file targets and builds native deny/allow decisions', () => {
    const events = translateHook(
      {
        hookEventName: 'PreToolUse',
        conversationId: 'conv-2',
        cwd: '/repo',
        toolCall: {
          id: 'tc_1',
          name: 'edit_file',
          args: { Path: 'src/auth.ts', Target: 'old', Replacement: 'new' },
        },
      },
      CTX,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'tool.pre',
      payload: {
        tool_name: 'edit_file',
        tool_use_id: 'tc_1',
        tool_input_summary: { file_path: 'src/auth.ts' },
      },
    });

    const ideEvents = translateHook(
      {
        hookEventName: 'PreToolUse',
        conversationId: 'conv-2',
        toolCall: {
          id: 'tc_2',
          name: 'replace_file_content',
          args: { TargetFile: 'src/db.ts' },
        },
      },
      CTX,
    );
    expect(ideEvents[0]?.payload.tool_input_summary).toMatchObject({ file_path: 'src/db.ts' });

    expect(denyPreToolUse('reserved')).toEqual({ decision: 'deny', reason: 'reserved' });
    expect(allowPreToolUse()).toEqual({ decision: 'allow' });
  });

  it('translates PostToolUse successes, command executions, file writes, and errors', () => {
    const cmdOk = translateHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-3',
        cwd: '/repo',
        toolCall: { id: 'tc_cmd', name: 'run_command', args: { CommandLine: 'pnpm test' } },
      },
      CTX,
    );
    expect(cmdOk.map((e) => e.type)).toEqual(['tool.post', 'command.executed']);
    expect(cmdOk[1]?.payload).toMatchObject({ command_display: 'pnpm test', cwd: '/repo' });

    const fileAdd = translateHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-3',
        toolCall: {
          id: 'tc_write',
          name: 'write_file',
          args: { Path: 'src/new.ts', Overwrite: false },
        },
      },
      CTX,
    );
    expect(fileAdd.map((e) => e.type)).toEqual(['tool.post', 'file.changed']);
    expect(fileAdd[1]?.payload).toMatchObject({ path: 'src/new.ts', change_kind: 'add' });

    const failed = translateHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-3',
        toolCall: { id: 'tc_err', name: 'run_command', args: { CommandLine: 'exit 1' } },
        error: 'Command exited with code 1',
      },
      CTX,
    );
    expect(failed.map((e) => e.type)).toEqual(['tool.failed']);
    expect(failed[0]?.payload.error_excerpt).toBe('Command exited with code 1');
  });

  it('translates Stop termination reasons and rejects malformed payloads', () => {
    expect(
      translateHook(
        { hookEventName: 'Stop', conversationId: 'conv-4', terminationReason: 'NO_TOOL_CALL' },
        CTX,
      )[0],
    ).toMatchObject({
      type: 'session.status',
      payload: { status: 'idle', detail: 'NO_TOOL_CALL' },
    });

    expect(
      translateHook(
        { hookEventName: 'Stop', conversationId: 'conv-4', terminationReason: 'USER_CANCELED' },
        CTX,
      )[0],
    ).toMatchObject({ type: 'session.ended', payload: { reason: 'interrupted' } });

    expect(
      translateHook(
        { hookEventName: 'Stop', conversationId: 'conv-4', terminationReason: 'ERROR' },
        CTX,
      )[0],
    ).toMatchObject({ type: 'session.ended', payload: { reason: 'failed' } });

    expect(translateHook({ hookEventName: 'UnknownEvent', conversationId: 'conv-4' }, CTX)).toEqual(
      [],
    );

    expect(() => translateHook({ hookEventName: 'SessionStart' }, CTX)).toThrow(AdapterError);
  });
});
