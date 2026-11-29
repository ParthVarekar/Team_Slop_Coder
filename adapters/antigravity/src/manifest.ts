import type { Fidelity } from '@weft/protocol';

export const PROVIDER = 'antigravity';
export const ADAPTER_VERSION = '0.0.0';

/** Capability manifest declaring Antigravity's telemetry fidelity and sync hard-block boundary. */
export interface CapabilityManifest {
  provider: string;
  adapter: string;
  version: string;
  fidelity: Fidelity;
  transport: readonly ('http' | 'command' | 'sse')[];
  enforcement: { preToolUse: boolean; mode: 'sync' | 'async' | 'none'; hardBlock: boolean };
  emittedTypes: readonly string[];
}

/**
 * Google Antigravity hooks (`hooks.json`) invoke command handlers synchronously
 * and accept `{"decision": "deny", "reason": "..."}` on `PreToolUse` stdout,
 * making it a real hard-enforcement boundary alongside high lifecycle fidelity.
 */
export const CAPABILITY_MANIFEST: CapabilityManifest = {
  provider: PROVIDER,
  adapter: 'hooks',
  version: ADAPTER_VERSION,
  fidelity: 'high',
  transport: ['command', 'http'],
  enforcement: { preToolUse: true, mode: 'sync', hardBlock: true },
  emittedTypes: [
    'session.started',
    'session.status',
    'session.ended',
    'prompt.submitted',
    'tool.pre',
    'tool.post',
    'tool.failed',
    'command.executed',
    'file.changed',
  ],
};
