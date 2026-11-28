import type {
  AdapterManifest,
  AffectedTestsResponse,
  Bootstrap,
  CompletionClaim,
  ConflictDetectionResult,
  ContractGateConfig,
  ContractGatesResponse,
  DaemonConfigSummary,
  EditConflict,
  FailingCheck,
  HandoffResult,
  MergeQueueEntry,
  MergeState,
  MergeTickOutcome,
  OverlapResult,
  RankedSuspect,
  Repo,
  RepoChange,
  RepoChangesResponse,
  RepoDiff,
  RetentionPolicy,
  RetentionPreview,
  RetentionResult,
  RetentionStatus,
  RevertCommitResult,
  RevertTestResult,
  Session,
  Task,
  TaskComment,
  TaskFields,
  TaskPriority,
  TaskState,
  ValidationRun,
  ValidationSelection,
  ValidationTrigger,
  WeftEvent,
  Worktree,
} from '../lib/types.js';

let secret = '';

/** Bootstrap the local daemon hook secret for loopback API calls. */
export async function bootstrap(): Promise<Bootstrap> {
  const res = await fetch('/v1/bootstrap');
  if (!res.ok) throw new Error(`bootstrap failed: ${res.status}`);
  const data = (await res.json()) as Bootstrap;
  secret = data.hook_secret;
  return data;
}

/** Return Bearer authorization headers for local daemon requests. */
export function authHeaders(): Record<string, string> {
  return secret ? { authorization: `Bearer ${secret}` } : {};
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: authHeaders() });
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  return (await res.json()) as T;
}

async function sendJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: {
      ...authHeaders(),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`${path} → ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return (await res.json()) as T;
}

interface RawLocalTask {
  task_id: string;
  project_id: string;
  repo_id: string | null;
  number: number | null;
  title: string;
  description: string | null;
  acceptance_criteria?: string | string[] | null;
  validation_requirements?: string | Record<string, unknown> | null;
  priority: string;
  state: string;
  expected_modules?: string | string[] | null;
  expected_files?: string | string[] | null;
  branch: string | null;
  workspace_id?: string | null;
  version: number;
  created_by?: string | null;
  parent_task_id?: string | null;
  edit_conflict?: string | EditConflict | null;
  updated_at: string | null;
}

interface RawLocalValidationRun extends Omit<ValidationRun, 'id'> {
  run_id: string;
  id?: string;
}

function parseStringArray(val: string | string[] | null | undefined): string[] {
  if (!val) return [];
  if (Array.isArray(val)) return val.map(String);
  try {
    const parsed: unknown = JSON.parse(val);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return val
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  }
}

function parseEditConflict(val: string | EditConflict | null | undefined): EditConflict | null {
  if (!val) return null;
  if (typeof val === 'object') return val;
  try {
    const parsed: unknown = JSON.parse(val);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as EditConflict)
      : null;
  } catch {
    return null;
  }
}

function mapLocalTask(t: RawLocalTask): Task {
  return {
    task_id: t.task_id,
    project_id: t.project_id,
    repo_id: t.repo_id,
    number: t.number,
    title: t.title,
    description: t.description,
    acceptance_criteria: parseStringArray(t.acceptance_criteria),
    validation_requirements: t.validation_requirements ?? null,
    priority: t.priority,
    state: t.state,
    expected_modules: parseStringArray(t.expected_modules),
    expected_files: parseStringArray(t.expected_files),
    branch: t.branch,
    workspace_id: t.workspace_id ?? null,
    version: t.version,
    created_by: t.created_by ?? null,
    parent_task_id: t.parent_task_id ?? null,
    edit_conflict: parseEditConflict(t.edit_conflict),
    updated_at: t.updated_at,
  };
}

function mapLocalRun(r: RawLocalValidationRun): ValidationRun {
  return {
    ...r,
    id: r.id ?? r.run_id,
  };
}

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, String(v));
  }
  const encoded = sp.toString();
  return encoded ? `?${encoded}` : '';
}

function encodeLocalFields(fields: TaskFields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (fields.title !== undefined) out.title = fields.title;
  if (fields.description !== undefined) out.description = fields.description;
  if (fields.acceptanceCriteria !== undefined) {
    out.acceptanceCriteria = Array.isArray(fields.acceptanceCriteria)
      ? fields.acceptanceCriteria.join('\n')
      : fields.acceptanceCriteria;
  }
  if (fields.priority !== undefined) out.priority = fields.priority;
  if (fields.expectedModules !== undefined) out.expectedModules = fields.expectedModules;
  if (fields.expectedFiles !== undefined) out.expectedFiles = fields.expectedFiles;
  if (fields.branch !== undefined) out.branch = fields.branch;
  return out;
}

export interface Health {
  ok: boolean;
  mode: string;
  device_id: string;
  project_id: string;
  events: number;
  pending: number;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  validationRequirements?: string;
  priority?: TaskPriority;
  repoId?: string;
  expectedModules?: string[];
  expectedFiles?: string[];
  branch?: string;
  parentTaskId?: string;
  state?: TaskState;
}

export interface ProvisionWorktreeInput {
  task_id: string;
  confirmed?: boolean;
  provisional?: boolean;
  base_ref?: string;
  owner_pid?: number;
}

export interface EnqueueMergeInput {
  task_id: string;
  branch: string;
  candidate_oid?: string;
  target_branch?: string;
  claimant_device_id?: string;
}

/** Local loopback daemon HTTP API client. */
export const api = {
  health: () => getJson<Health>('/healthz'),
  config: () => getJson<DaemonConfigSummary>('/v1/config'),
  adapters: () => getJson<{ adapters: AdapterManifest[] }>('/v1/adapters'),
  events: (after = 0) =>
    getJson<{
      events: WeftEvent[];
      cursor: number;
      ranges?: { sequenceKind: string; seqStart: number; seqEnd: number }[];
    }>(`/v1/events?after=${after}&limit=1000`),
  retentionStatus: () => getJson<RetentionStatus>('/v1/retention/status'),
  retentionPreview: (cutoff: string, batchLimit: number) =>
    sendJson<RetentionPreview>('POST', '/v1/retention/preview', { cutoff, batchLimit }),
  retentionApply: (preview: RetentionPreview, runId: string) =>
    sendJson<RetentionResult>('POST', '/v1/retention/apply', {
      runId,
      fingerprint: preview.fingerprint,
      cutoff: preview.cutoff,
      policy: preview.policy satisfies RetentionPolicy,
      confirm: true,
    }),
  sessions: () => getJson<{ sessions: Session[] }>('/v1/sessions'),
  async tasks(opts?: { state?: TaskState; limit?: number }): Promise<{ tasks: Task[] }> {
    const res = await getJson<{ tasks: RawLocalTask[] }>(
      `/v1/tasks${qs({ state: opts?.state, limit: opts?.limit })}`,
    );
    return { tasks: res.tasks.map(mapLocalTask) };
  },
  async getTask(id: string): Promise<{ task: Task }> {
    const res = await getJson<{ task: RawLocalTask }>(`/v1/tasks/${encodeURIComponent(id)}`);
    return { task: mapLocalTask(res.task) };
  },
  async createTask(input: CreateTaskInput): Promise<{ task: Task }> {
    const res = await sendJson<{ task: RawLocalTask }>('POST', '/v1/tasks', input);
    return { task: mapLocalTask(res.task) };
  },
  async updateTask(id: string, version: number, fields: TaskFields): Promise<{ task: Task }> {
    const res = await sendJson<{ task: RawLocalTask }>(
      'PATCH',
      `/v1/tasks/${encodeURIComponent(id)}`,
      { version, fields: encodeLocalFields(fields) },
    );
    return { task: mapLocalTask(res.task) };
  },
  async transitionTask(
    id: string,
    version: number,
    to: string,
    reason?: string,
  ): Promise<{ task: Task }> {
    const res = await sendJson<{ task: RawLocalTask }>(
      'POST',
      `/v1/tasks/${encodeURIComponent(id)}/transition`,
      { version, to, ...(reason ? { reason } : {}) },
    );
    return { task: mapLocalTask(res.task) };
  },
  claimCompletion: (id: string, claimText: string, sessionId?: string) =>
    sendJson<{ claim: CompletionClaim }>(
      'POST',
      `/v1/tasks/${encodeURIComponent(id)}/claim-completion`,
      { claim_text: claimText, ...(sessionId ? { session_id: sessionId } : {}) },
    ),
  taskClaims: (id: string) =>
    getJson<{ claims: CompletionClaim[] }>(`/v1/tasks/${encodeURIComponent(id)}/claims`),
  taskHandoff: (id: string, opts?: { as_of?: number; recent_since?: number; recap?: boolean }) =>
    getJson<HandoffResult>(
      `/v1/tasks/${encodeURIComponent(id)}/handoff${qs({
        as_of: opts?.as_of,
        recent_since: opts?.recent_since,
        recap: opts?.recap !== undefined ? (opts.recap ? 'true' : 'false') : undefined,
      })}`,
    ),
  taskComments: (id: string) =>
    getJson<{ comments: TaskComment[] }>(`/v1/tasks/${encodeURIComponent(id)}/comments`),
  addTaskComment: (id: string, body: string) =>
    sendJson<{ comment: TaskComment }>('POST', `/v1/tasks/${encodeURIComponent(id)}/comments`, {
      body,
    }),

  repos: () => getJson<{ repos: Repo[]; backend: string | null }>('/v1/repos'),
  registerRepo: (path: string) => sendJson<{ repo: Repo }>('POST', '/v1/repos', { path }),
  scanRepo: (id: string) => sendJson<unknown>('POST', `/v1/repos/${encodeURIComponent(id)}/scan`),
  wipRepo: (id: string) => sendJson<unknown>('POST', `/v1/repos/${encodeURIComponent(id)}/wip`),
  archiveRepo: (id: string) =>
    sendJson<{ ok: boolean }>('DELETE', `/v1/repos/${encodeURIComponent(id)}`),

  async repoChanges(
    repoId: string,
    opts?: { worktreeId?: string; branch?: string },
  ): Promise<RepoChangesResponse> {
    const res = await getJson<RepoChangesResponse | RepoChange[]>(
      `/v1/repos/${encodeURIComponent(repoId)}/changes${qs({
        worktree_id: opts?.worktreeId,
        branch: opts?.branch,
      })}`,
    );
    return Array.isArray(res) ? { changes: res } : res;
  },
  async repoDiff(
    repoId: string,
    opts: { path: string; worktreeId?: string; branch?: string },
  ): Promise<RepoDiff> {
    const res = await getJson<RepoDiff | { diff: RepoDiff }>(
      `/v1/repos/${encodeURIComponent(repoId)}/diff${qs({
        path: opts.path,
        worktree_id: opts.worktreeId,
        branch: opts.branch,
      })}`,
    );
    return 'diff' in res ? res.diff : res;
  },
  revertCommit: (repoId: string, input: { commitOid: string; worktreeId?: string }) =>
    sendJson<RevertCommitResult>('POST', `/v1/repos/${encodeURIComponent(repoId)}/revert`, {
      commit_oid: input.commitOid,
      ...(input.worktreeId ? { worktree_id: input.worktreeId } : {}),
    }),

  worktrees: (repoId: string) =>
    getJson<{ worktrees: Worktree[] }>(`/v1/repos/${encodeURIComponent(repoId)}/worktrees`),
  provisionWorktree: (repoId: string, input: ProvisionWorktreeInput) =>
    sendJson<{ worktree: Worktree }>(
      'POST',
      `/v1/repos/${encodeURIComponent(repoId)}/worktrees`,
      input,
    ),
  recoverWorktrees: (repoId: string) =>
    sendJson<{ recovered: string[] }>(
      'POST',
      `/v1/repos/${encodeURIComponent(repoId)}/worktrees/recover`,
    ),
  wipWorktree: (worktreeId: string) =>
    sendJson<{ wip: unknown }>('POST', `/v1/worktrees/${encodeURIComponent(worktreeId)}/wip`),
  assignWorktree: (worktreeId: string, pid: number) =>
    sendJson<{ worktree: Worktree }>(
      'POST',
      `/v1/worktrees/${encodeURIComponent(worktreeId)}/assign`,
      { pid },
    ),
  removeWorktree: (worktreeId: string) =>
    sendJson<{ removed: boolean; wip: unknown }>(
      'DELETE',
      `/v1/worktrees/${encodeURIComponent(worktreeId)}`,
    ),

  detectConflicts: (
    repoId: string,
    input: { tasks: { task_id: string; branch: string }[]; base_ref?: string; epoch?: number },
  ) =>
    sendJson<ConflictDetectionResult>(
      'POST',
      `/v1/repos/${encodeURIComponent(repoId)}/conflicts/detect`,
      input,
    ),
  detectOverlaps: (
    repoId: string,
    input: { tasks: { task_id: string; branch: string }[]; base_ref?: string; epoch?: number },
  ) => sendJson<OverlapResult>('POST', `/v1/repos/${encodeURIComponent(repoId)}/overlaps`, input),

  async validationRuns(opts?: {
    repo_id?: string;
    task_id?: string;
    limit?: number;
  }): Promise<{ runs: ValidationRun[] }> {
    const res = await getJson<{ runs: RawLocalValidationRun[] }>(
      `/v1/validation/runs${qs({
        repo_id: opts?.repo_id,
        task_id: opts?.task_id,
        limit: opts?.limit,
      })}`,
    );
    return { runs: res.runs.map(mapLocalRun) };
  },
  async validationRun(runId: string): Promise<{ run: ValidationRun }> {
    const res = await getJson<{ run: RawLocalValidationRun }>(
      `/v1/validation/runs/${encodeURIComponent(runId)}`,
    );
    return { run: mapLocalRun(res.run) };
  },
  async runValidation(
    repoId: string,
    input: {
      task_id?: string;
      candidate?: string;
      trigger?: ValidationTrigger;
      selection?: ValidationSelection;
    } = {},
  ): Promise<{ run: ValidationRun }> {
    const res = await sendJson<{ run: RawLocalValidationRun }>(
      'POST',
      `/v1/repos/${encodeURIComponent(repoId)}/validation/run`,
      input,
    );
    return { run: mapLocalRun(res.run) };
  },
  affectedTests: (
    repoId: string,
    input: { changed_paths: string[]; path?: string; exclude?: string },
  ) =>
    sendJson<AffectedTestsResponse>(
      'POST',
      `/v1/repos/${encodeURIComponent(repoId)}/affected-tests`,
      input,
    ),
  contractGates: (repoId: string, gates: ContractGateConfig[]) =>
    sendJson<ContractGatesResponse>(
      'POST',
      `/v1/repos/${encodeURIComponent(repoId)}/contract-gates`,
      { gates },
    ),

  mergeEntries: (repoId: string, state?: MergeState) =>
    getJson<{ entries: MergeQueueEntry[] }>(
      `/v1/repos/${encodeURIComponent(repoId)}/merge/entries${qs({ state })}`,
    ),
  enqueueMerge: (repoId: string, input: EnqueueMergeInput) =>
    sendJson<{ entry: MergeQueueEntry }>(
      'POST',
      `/v1/repos/${encodeURIComponent(repoId)}/merge/enqueue`,
      input,
    ),
  tickMerge: (repoId: string) =>
    sendJson<MergeTickOutcome>('POST', `/v1/repos/${encodeURIComponent(repoId)}/merge/tick`),

  attribute: (
    repoId: string,
    input: { baseline_oid: string; head?: string; failing_checks: FailingCheck[] },
  ) =>
    sendJson<{ repo_id: string; suspects: RankedSuspect[] }>(
      'POST',
      `/v1/repos/${encodeURIComponent(repoId)}/attribution`,
      input,
    ),
  revertTest: (repoId: string, input: { suspect_oid: string; head?: string }) =>
    sendJson<RevertTestResult & { repo_id: string }>(
      'POST',
      `/v1/repos/${encodeURIComponent(repoId)}/revert-test`,
      input,
    ),
};
