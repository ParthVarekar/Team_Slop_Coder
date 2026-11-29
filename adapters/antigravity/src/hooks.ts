import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AgentInfo, Privacy } from '@weft/protocol';
import { PROVIDER, ADAPTER_VERSION } from './manifest.js';

/** Machine/project context supplied by the daemon; the adapter stays stateless. */
export interface AdapterContext {
  deviceId: string;
  projectId: string;
  userId: string;
  repoId?: string;
  cwd?: string;
  model?: string;
}

/** Translated protocol-v1 event draft produced before daemon envelope stamping. */
export interface AdapterEvent {
  type: string;
  payload: Record<string, unknown>;
  providerSessionId: string;
  agent: AgentInfo | null;
  privacy?: Privacy;
}

/** Thrown when an incoming Antigravity hook payload fails schema validation. */
export class AdapterError extends Error {
  constructor(
    readonly code: 'invalid_hook',
    message: string,
  ) {
    super(message);
    this.name = 'AdapterError';
  }
}

const ToolCallSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    args: z.record(z.unknown()).optional(),
  })
  .passthrough();

/**
 * Antigravity hook stdin/HTTP payload (`hooks.md`: protojson camelCase keys).
 * Snake-case equivalents (`session_id`, `hook_event_name`, `model`) are accepted
 * as optional fallbacks for synthetic HTTP callers.
 */
const AntigravityHookSchema = z
  .object({
    conversationId: z.string().min(1).optional(),
    session_id: z.string().min(1).optional(),
    hookEventName: z.string().min(1).optional(),
    hook_event_name: z.string().min(1).optional(),
    workspacePaths: z.array(z.string()).optional(),
    transcriptPath: z.string().optional(),
    artifactDirectoryPath: z.string().optional(),
    modelName: z.string().optional(),
    model: z.string().optional(),
    lastUserInput: z.string().optional(),
    cwd: z.string().optional(),
    toolCall: ToolCallSchema.optional(),
    stepIdx: z.number().int().optional(),
    error: z.string().optional(),
    invocationNum: z.number().int().optional(),
    initialNumSteps: z.number().int().optional(),
    executionNum: z.number().int().optional(),
    terminationReason: z.string().optional(),
    fullyIdle: z.boolean().optional(),
    continuationActive: z.boolean().optional(),
    tool_name: z.string().optional(),
    tool_use_id: z.string().optional(),
    tool_input: z.record(z.unknown()).optional(),
  })
  .passthrough()
  .refine((data) => Boolean(data.conversationId ?? data.session_id), {
    message: 'conversationId is required',
  })
  .refine((data) => Boolean(data.hookEventName ?? data.hook_event_name), {
    message: 'hookEventName is required',
  });

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value;
}

function digest(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 16)}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function firstString(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string' && val.length > 0) return val;
  }
  return undefined;
}

const FILE_PATH_ARG_KEYS = [
  'TargetFile',
  'target_file',
  'FilePath',
  'file_path',
  'AbsolutePath',
  'Path',
  'path',
] as const;

const COMMAND_ARG_KEYS = ['CommandLine', 'command', 'cmd'] as const;

const FILE_EDIT_TOOLS = new Set([
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write_file',
  'edit_file',
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
]);

const CREATE_FILE_TOOLS = new Set(['write_to_file', 'write_file', 'Write']);

const SHELL_TOOLS = new Set(['run_command', 'Bash', 'Shell', 'execute_command']);

const SUMMARY_KEYS = [
  ...FILE_PATH_ARG_KEYS,
  ...COMMAND_ARG_KEYS,
  'Query',
  'query',
  'SearchDirectory',
  'Url',
  'url',
  'Description',
  'description',
] as const;

function summarizeToolArgs(
  toolName: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const filePath = firstString(args, FILE_PATH_ARG_KEYS);
  if (filePath && FILE_EDIT_TOOLS.has(toolName)) {
    out.file_path = truncate(filePath, 200);
  }
  const command = firstString(args, COMMAND_ARG_KEYS);
  if (command) {
    out.command = truncate(command, 200);
  }
  for (const key of SUMMARY_KEYS) {
    if (out[key] !== undefined) continue;
    const val = args[key];
    if (val !== undefined) out[key] = typeof val === 'string' ? truncate(val, 200) : val;
  }
  if (Object.keys(out).length === 0) {
    for (const [key, val] of Object.entries(args).slice(0, 5)) {
      out[key] = typeof val === 'string' ? truncate(val, 200) : val;
    }
  }
  return out;
}

/** Antigravity `PreToolUse` stdout JSON response. */
export interface AntigravityPreToolUseDecision {
  decision: 'allow' | 'deny' | 'ask' | 'force_ask';
  reason?: string;
}

/** Build a synchronous hard-block `PreToolUse` response for Antigravity hooks. */
export function denyPreToolUse(reason: string): AntigravityPreToolUseDecision {
  return { decision: 'deny', reason };
}

/** Build a synchronous allow `PreToolUse` response so Antigravity proceeds normally. */
export function allowPreToolUse(): AntigravityPreToolUseDecision {
  return { decision: 'allow' };
}

/**
 * Translate a Google Antigravity lifecycle hook payload into protocol-v1
 * event drafts. Unknown hook events yield no events; invalid input throws.
 */
export function translateHook(raw: unknown, ctx: AdapterContext): AdapterEvent[] {
  const parsed = AntigravityHookSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AdapterError('invalid_hook', parsed.error.issues.map((i) => i.message).join('; '));
  }
  const h = parsed.data;
  const providerSessionId = (h.conversationId ?? h.session_id) as string;
  const hookEventName = (h.hookEventName ?? h.hook_event_name) as string;
  const model = h.modelName ?? h.model ?? ctx.model;
  const agent: AgentInfo = {
    provider: PROVIDER,
    adapter: `hooks@${ADAPTER_VERSION}`,
    ...(model ? { model } : {}),
  };
  const cwd = h.cwd ?? h.workspacePaths?.[0] ?? ctx.cwd ?? '.';
  const base = { providerSessionId, agent };

  switch (hookEventName) {
    case 'SessionStart':
      return [
        {
          ...base,
          type: 'session.started',
          payload: {
            cwd,
            fidelity: 'high',
            ...(model ? { model } : {}),
            ...(h.workspacePaths?.length ? { workspace_paths: h.workspacePaths } : {}),
          },
        },
      ];

    case 'PreInvocation': {
      const events: AdapterEvent[] = [];
      const prompt = h.lastUserInput;
      if (typeof prompt === 'string' && prompt.length > 0 && (h.invocationNum ?? 1) <= 1) {
        events.push({
          ...base,
          type: 'prompt.submitted',
          payload: { prompt_summary: truncate(prompt, 400), prompt_hash: digest(prompt) },
        });
      }
      events.push({
        ...base,
        type: 'session.status',
        payload: { status: 'running', detail: 'thinking' },
      });
      return events;
    }

    case 'PostInvocation':
      return [
        {
          ...base,
          type: 'session.status',
          payload: { status: 'running', detail: 'working' },
        },
      ];

    case 'PreToolUse': {
      const toolName = h.toolCall?.name ?? h.tool_name ?? 'unknown';
      const toolUseId = h.toolCall?.id ?? h.tool_use_id;
      const args = asRecord(h.toolCall?.args ?? h.tool_input);
      return [
        {
          ...base,
          type: 'tool.pre',
          payload: {
            tool_name: toolName,
            tool_input_summary: summarizeToolArgs(toolName, args),
            ...(toolUseId ? { tool_use_id: toolUseId } : {}),
          },
        },
      ];
    }

    case 'PostToolUse': {
      const toolName = h.toolCall?.name ?? h.tool_name ?? 'unknown';
      const toolUseId = h.toolCall?.id ?? h.tool_use_id;
      const args = asRecord(h.toolCall?.args ?? h.tool_input);
      const errText = h.error;
      if (typeof errText === 'string' && errText.length > 0) {
        return [
          {
            ...base,
            type: 'tool.failed',
            payload: {
              tool_name: toolName,
              error_class: 'tool_error',
              error_excerpt: truncate(errText, 2048),
              ...(toolUseId ? { tool_use_id: toolUseId } : {}),
            },
          },
        ];
      }

      const events: AdapterEvent[] = [
        {
          ...base,
          type: 'tool.post',
          payload: {
            tool_name: toolName,
            success: true,
            ...(toolUseId ? { tool_use_id: toolUseId } : {}),
          },
        },
      ];
      if (SHELL_TOOLS.has(toolName)) {
        const command = firstString(args, COMMAND_ARG_KEYS);
        if (command) {
          events.push({
            ...base,
            type: 'command.executed',
            payload: { command_display: command, cwd },
          });
        }
      }
      if (FILE_EDIT_TOOLS.has(toolName)) {
        const targetPath = firstString(args, FILE_PATH_ARG_KEYS);
        if (targetPath) {
          const isCreate = CREATE_FILE_TOOLS.has(toolName) && args.Overwrite === false;
          events.push({
            ...base,
            type: 'file.changed',
            payload: {
              path: targetPath,
              change_kind: isCreate ? 'add' : 'modify',
              source: 'agent_tool',
            },
          });
        }
      }
      return events;
    }

    case 'Stop': {
      const reason = h.terminationReason;
      if (reason === 'USER_CANCELED') {
        return [{ ...base, type: 'session.ended', payload: { reason: 'interrupted' } }];
      }
      if (reason === 'ERROR') {
        return [{ ...base, type: 'session.ended', payload: { reason: 'failed' } }];
      }
      return [
        {
          ...base,
          type: 'session.status',
          payload: {
            status: 'idle',
            ...(reason ? { detail: reason } : {}),
          },
        },
      ];
    }

    default:
      return [];
  }
}
