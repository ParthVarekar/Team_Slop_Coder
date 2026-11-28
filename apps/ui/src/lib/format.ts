import { actorLabel, type Actor, type WeftEvent } from './types.js';

/** Extract the top-level category prefix of an event type. */
export function categoryOf(type: string): string {
  const dot = type.indexOf('.');
  return dot === -1 ? type : type.slice(0, dot);
}

const CATEGORY_LABELS: Record<string, string> = {
  session: 'Session',
  prompt: 'Prompt',
  tool: 'Tool',
  command: 'Command',
  file: 'File',
  symbols: 'Symbols',
  commit: 'Commit',
  branch: 'Branch',
  worktree: 'Worktree',
  task: 'Task',
  reservation: 'Reservation',
  conflict: 'Conflict',
  merge: 'Merge',
  summary: 'Summary',
  validation: 'Validation',
  check: 'Check',
  health: 'Health',
  notification: 'Notice',
};

/** Human label for an event category. */
export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

/** Primer-derived accent per event category (dark theme). */
export const CATEGORY_COLOR: Record<string, string> = {
  session: '#a371f7',
  prompt: '#a371f7',
  tool: '#79c0ff',
  command: '#79c0ff',
  file: '#7ee787',
  symbols: '#7ee787',
  commit: '#ffa657',
  branch: '#ffa657',
  worktree: '#ffa657',
  task: '#f778ba',
  reservation: '#f778ba',
  conflict: '#ff7b72',
  merge: '#d2a8ff',
  validation: '#56d364',
  check: '#56d364',
  health: '#56d364',
  summary: '#8b949e',
  notification: '#e3b341',
};

/** Accent color for an event category. */
export function categoryColor(category: string): string {
  return CATEGORY_COLOR[category] ?? '#8b949e';
}

const NOTIFICATION_KIND_LABEL: Record<string, string> = {
  approval: 'Approval',
  question: 'Question',
  failure: 'Failure',
  conflict: 'Conflict',
  mention: 'Mention',
};

/** Human label for a notification kind. */
export function notificationKindLabel(kind: string): string {
  return NOTIFICATION_KIND_LABEL[kind] ?? kind;
}

const NOTIFICATION_KIND_COLOR: Record<string, string> = {
  approval: '#d29922',
  question: '#4493f8',
  failure: '#f85149',
  conflict: '#ff7b72',
  mention: '#a371f7',
};

/** Accent color for a notification kind. */
export function notificationKindColor(kind: string): string {
  return NOTIFICATION_KIND_COLOR[kind] ?? '#8b949e';
}

/** Format an ISO timestamp as HH:MM:SS. */
export function formatClock(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** Format an ISO timestamp relative to `now`. */
export function formatRelative(ts: string, now: number = Date.now()): string {
  const t = new Date(ts).getTime();
  if (Number.isNaN(t)) return '';
  const delta = Math.max(0, now - t);
  const s = Math.floor(delta / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Format a duration in milliseconds compactly. */
export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return `${m}m ${rem}s`;
}

/** Format a byte count into B, KB, or MB. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Abbreviate a prefixed identifier to its last 8 characters. */
export function shortId(id: string | undefined | null): string {
  if (!id) return '—';
  const underscore = id.indexOf('_');
  const tail = underscore === -1 ? id : id.slice(underscore + 1);
  return tail.slice(-8);
}

/** Return the final path segment of a file path. */
export function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

/** Display name for a comment/event author. */
export function authorName(author: Actor | string): string {
  if (typeof author === 'string') return author;
  if ('system' in author) return author.system || 'system';
  return author.agent ? `${author.agent.provider} (${author.user_id})` : author.user_id;
}

/** One-line human summary of an event for rows and grouping labels. */
export function eventSummary(e: WeftEvent): string {
  const p = e.payload;
  switch (e.type) {
    case 'session.started':
      return `Session started${typeof p.model === 'string' ? ` · ${p.model}` : ''}`;
    case 'session.status':
      return `Status → ${String(p.status ?? 'unknown')}`;
    case 'session.ended':
      return `Session ended · ${String(p.reason ?? 'completed')}`;
    case 'prompt.submitted':
      return typeof p.prompt_summary === 'string' ? p.prompt_summary : 'Prompt submitted';
    case 'tool.pre':
    case 'tool.post':
    case 'tool.failed':
      return `${String(p.tool_name ?? 'tool')}${e.type === 'tool.failed' ? ' failed' : ''}`;
    case 'command.executed':
      return typeof p.command_display === 'string' ? p.command_display : 'Command';
    case 'file.changed':
      return `${String(p.change_kind ?? 'modify')} ${String(p.path ?? '')}`.trim();
    case 'symbols.changed':
      return `Symbols ${String(p.path ?? '')}`.trim();
    case 'task.created':
    case 'task.updated':
      return `Task ${e.type.split('.')[1]}`;
    case 'task.state_changed':
      return `Task ${String(p.from ?? '?')} → ${String(p.to ?? '?')}`;
    case 'task.claimed':
      return `Task claimed${p.provisional ? ' (provisional)' : ''}`;
    case 'task.released':
      return 'Task released → ready';
    case 'task.claim_rejected':
      return `Claim rejected${typeof p.reason === 'string' ? `: ${p.reason}` : ''}`;
    case 'task.completion_claimed':
      return `Completion claimed (unverified)`;
    case 'task.commented':
      return `Comment by ${actorLabel(e.actor)}`;
    case 'commit.created':
      return `Commit ${typeof p.oid === 'string' ? p.oid.slice(0, 8) : ''}`;
    case 'branch.created':
    case 'branch.updated':
      return `Branch ${String(p.name ?? '')}`.trim();
    case 'worktree.created':
    case 'worktree.removed':
      return `Worktree ${e.type.split('.')[1]} ${String(p.branch ?? '')}`.trim();
    case 'reservation.acquired':
    case 'reservation.released':
    case 'reservation.denied':
      return `Reservation ${e.type.split('.')[1]} ${String(p.path_glob ?? '')}`.trim();
    case 'conflict.detected':
      return `Conflict ${String(p.kind ?? '')} (${String(p.severity ?? 'warning')})`.trim();
    case 'conflict.resolved':
    case 'conflict.dismissed':
      return `Conflict ${e.type.split('.')[1]}`;
    case 'validation.started':
      return `Validation started (${String(p.selection ?? 'full')})`;
    case 'check.completed':
      return `Check ${String(p.check_id ?? '')} exit ${String(p.exit_code ?? '?')}`.trim();
    case 'validation.completed':
      return `Validation ${String(p.state ?? 'completed')}`;
    case 'merge.queued':
    case 'merge.testing':
    case 'merge.merged':
    case 'merge.ejected':
      return `Merge ${e.type.split('.')[1]}${typeof p.reason === 'string' ? `: ${p.reason}` : ''}`;
    case 'health.baseline_established':
      return `Baseline ${String(p.branch ?? '')}`.trim();
    case 'health.regression':
      return `Regression ${String(p.state ?? 'open')}`;
    case 'notification.created':
      return typeof p.title === 'string' ? p.title : `Notification (${String(p.kind ?? 'notice')})`;
    default:
      return e.type;
  }
}
