import type {
  Actor,
  CompletionClaim,
  ConflictCard,
  ConflictHistoryEvent,
  ConflictKind,
  ConflictSeverity,
  ConflictState,
  DirectoryEntry,
  EditConflict,
  ExecutorLease,
  FailingCheck,
  HealthBaseline,
  MergeQueueEntry,
  MergeState,
  Notification,
  NotificationState,
  RankedSuspect,
  Regression,
  RetentionPreview,
  RetentionResult,
  RetentionStatus,
  SuspectChange,
  Task,
  TaskClaimResult,
  TaskComment,
  TaskFields,
  TaskState,
  TeamConnection,
  ValidationRun,
  ValidationRunState,
  WebhookDeliveryAttemptInfo,
  WebhookDeliveryInfo,
  WebhookInfo,
  WeftEvent,
} from '../lib/types.js';

/** Server TaskSnapshot uses `id`; the UI Task uses `task_id` and has no mtime. */
interface ServerTask {
  id: string;
  project_id: string;
  repo_id: string | null;
  number: number | null;
  title: string;
  description: string | null;
  acceptance_criteria?: string[];
  validation_requirements?: Record<string, unknown>;
  priority: string;
  state: string;
  expected_modules?: string[];
  expected_files?: string[];
  branch: string | null;
  workspace_id?: string | null;
  version: number;
  created_by?: string | null;
  parent_task_id?: string | null;
  edit_conflict?: EditConflict | null;
}

function mapTask(t: ServerTask): Task {
  return {
    task_id: t.id,
    project_id: t.project_id,
    repo_id: t.repo_id,
    number: t.number,
    title: t.title,
    description: t.description,
    acceptance_criteria: t.acceptance_criteria ?? [],
    validation_requirements: t.validation_requirements ?? null,
    priority: t.priority,
    state: t.state,
    expected_modules: t.expected_modules ?? [],
    expected_files: t.expected_files ?? [],
    branch: t.branch,
    workspace_id: t.workspace_id ?? null,
    version: t.version,
    created_by: t.created_by ?? null,
    parent_task_id: t.parent_task_id ?? null,
    edit_conflict: t.edit_conflict ?? null,
    updated_at: null,
  };
}

function mapServerRun(r: ValidationRun): ValidationRun {
  return {
    ...r,
    run_id: r.run_id ?? r.id,
  };
}

function encodeTeamFields(fields: TaskFields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (fields.title !== undefined) out.title = fields.title;
  if (fields.description !== undefined) out.description = fields.description;
  if (fields.acceptanceCriteria !== undefined) {
    out.acceptanceCriteria = Array.isArray(fields.acceptanceCriteria)
      ? fields.acceptanceCriteria
      : fields.acceptanceCriteria
        ? fields.acceptanceCriteria
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
  }
  if (fields.priority !== undefined) out.priority = fields.priority;
  if (fields.expectedModules !== undefined) out.expectedModules = fields.expectedModules;
  if (fields.expectedFiles !== undefined) out.expectedFiles = fields.expectedFiles;
  if (fields.branch !== undefined) out.branch = fields.branch;
  return out;
}

export interface CreateTeamTaskInput {
  title: string;
  description?: string;
  acceptanceCriteria?: string[];
  validationRequirements?: Record<string, unknown>;
  priority?: string;
  repoId?: string;
  expectedModules?: string[];
  expectedFiles?: string[];
  branch?: string;
  parentTaskId?: string;
  state?: TaskState;
}

export interface TeamEnqueueMergeInput {
  repo_id: string;
  task_id: string;
  branch: string;
  candidate_oid?: string;
  target_branch?: string;
  claimant_device_id?: string;
}

/**
 * Team-server HTTP client. Unlike the local daemon client (relative paths + a
 * bootstrapped hook secret), this addresses an absolute server origin with a
 * project-scoped Bearer token and stamps projectId on every request. Task
 * transitions use the server's optimistic-concurrency `baseVersion` field.
 */
export function teamClient(connection: TeamConnection) {
  const base = connection.serverUrl.replace(/\/+$/, '');
  const headers = { authorization: `Bearer ${connection.token}` };
  const project = `projectId=${encodeURIComponent(connection.projectId)}`;

  function buildQuery(extra: Record<string, unknown>): string {
    const sp = new URLSearchParams({ projectId: connection.projectId });
    for (const [k, v] of Object.entries(extra)) {
      if (
        (typeof v === 'string' && v !== '') ||
        typeof v === 'number' ||
        typeof v === 'boolean'
      ) {
        sp.set(k, String(v));
      }
    }
    return sp.toString();
  }

  async function get<T>(path: string): Promise<T> {
    const res = await fetch(`${base}${path}`, { headers });
    if (!res.ok) throw new Error(`${path} → ${res.status}`);
    return (await res.json()) as T;
  }

  async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...headers,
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

  return {
    health: () => get<{ ok: boolean; database: string }>('/healthz'),
    events: (after = 0) =>
      get<{
        events: WeftEvent[];
        cursor: { last_seq: number; min_seq: number };
        resync: boolean;
        ranges?: {
          sequenceKind: string;
          seqStart: number;
          seqEnd: number;
          runId?: string;
          summaryEventId?: string | null;
        }[];
      }>(`/v1/events?${project}&afterSeq=${after}&limit=1000`),
    eventsSearch: (opts: {
      q?: string;
      type?: string;
      sessionId?: string;
      taskId?: string;
      repoId?: string;
      afterSeq?: number;
      beforeSeq?: number;
      limit?: number;
    }) => get<{ events: WeftEvent[] }>(`/v1/events/search?${buildQuery(opts)}`),

    async tasks(state?: TaskState): Promise<{ tasks: Task[] }> {
      const r = await get<{ tasks: ServerTask[] }>(`/v1/tasks?${buildQuery({ state })}`);
      return { tasks: r.tasks.map(mapTask) };
    },
    async getTask(id: string): Promise<{ task: Task }> {
      const r = await get<{ task: ServerTask }>(`/v1/tasks/${encodeURIComponent(id)}?${project}`);
      return { task: mapTask(r.task) };
    },
    async createTask(input: CreateTeamTaskInput): Promise<{ task: Task }> {
      const r = await send<{ task: ServerTask }>('POST', '/v1/tasks', {
        projectId: connection.projectId,
        ...input,
      });
      return { task: mapTask(r.task) };
    },
    async updateTask(id: string, baseVersion: number, fields: TaskFields): Promise<{ task: Task }> {
      const r = await send<{ task: ServerTask }>('PATCH', `/v1/tasks/${encodeURIComponent(id)}`, {
        projectId: connection.projectId,
        baseVersion,
        fields: encodeTeamFields(fields),
      });
      return { task: mapTask(r.task) };
    },
    async transitionTask(
      id: string,
      baseVersion: number,
      to: string,
      reason?: string,
    ): Promise<{ task: Task }> {
      const r = await send<{ task: ServerTask }>(
        'POST',
        `/v1/tasks/${encodeURIComponent(id)}/transition`,
        {
          projectId: connection.projectId,
          baseVersion,
          to,
          ...(reason ? { reason } : {}),
        },
      );
      return { task: mapTask(r.task) };
    },
    async claimTask(
      id: string,
      input: {
        baseVersion?: number;
        claimant?: Actor;
        deviceId?: string;
        provisional?: boolean;
      } = {},
    ): Promise<TaskClaimResult> {
      const r = await send<
        | { ok: true; snapshot: ServerTask; provisional: boolean }
        | { ok: false; reason: string; version: number; winner_claimant: Actor | null }
      >('POST', `/v1/tasks/${encodeURIComponent(id)}/claim`, {
        projectId: connection.projectId,
        ...input,
      });
      return r.ok
        ? { ok: true, task: mapTask(r.snapshot), provisional: r.provisional }
        : {
            ok: false,
            reason: r.reason,
            version: r.version,
            winner_claimant: r.winner_claimant,
          };
    },
    async releaseTask(id: string, baseVersion: number): Promise<{ task: Task }> {
      const r = await send<{ task: ServerTask }>(
        'POST',
        `/v1/tasks/${encodeURIComponent(id)}/release`,
        { projectId: connection.projectId, baseVersion },
      );
      return { task: mapTask(r.task) };
    },
    async resolveEditConflict(
      id: string,
      baseVersion: number,
      fields: TaskFields,
    ): Promise<{ task: Task }> {
      const r = await send<{ task: ServerTask }>(
        'POST',
        `/v1/tasks/${encodeURIComponent(id)}/resolve-conflict`,
        {
          projectId: connection.projectId,
          baseVersion,
          fields: encodeTeamFields(fields),
        },
      );
      return { task: mapTask(r.task) };
    },
    taskDependencies: (id: string) =>
      get<{ dependsOn: string[] }>(`/v1/tasks/${encodeURIComponent(id)}/dependencies?${project}`),
    addTaskDependency: (id: string, dependsOn: string) =>
      send<{ ok: boolean; taskId: string; dependsOn: string }>(
        'POST',
        `/v1/tasks/${encodeURIComponent(id)}/dependencies`,
        { projectId: connection.projectId, dependsOn },
      ),
    removeTaskDependency: (id: string, dependsOn: string) =>
      send<{ ok: boolean }>(
        'DELETE',
        `/v1/tasks/${encodeURIComponent(id)}/dependencies/${encodeURIComponent(dependsOn)}?${project}`,
      ),
    taskClaims: (id: string) =>
      get<{ claims: CompletionClaim[] }>(`/v1/tasks/${encodeURIComponent(id)}/claims?${project}`),
    claimCompletion: (id: string, claimText: string, sessionId?: string) =>
      send<{ claim: CompletionClaim }>(
        'POST',
        `/v1/tasks/${encodeURIComponent(id)}/claim-completion`,
        {
          projectId: connection.projectId,
          claim_text: claimText,
          ...(sessionId ? { session_id: sessionId } : {}),
        },
      ),
    taskComments: (id: string) =>
      get<{ comments: TaskComment[] }>(`/v1/tasks/${encodeURIComponent(id)}/comments?${project}`),
    addTaskComment: (id: string, body: string) =>
      send<{ comment: TaskComment }>('POST', `/v1/tasks/${encodeURIComponent(id)}/comments`, {
        projectId: connection.projectId,
        body,
      }),
    async computeReady(): Promise<{ promoted: Task[] }> {
      const r = await send<{ promoted: ServerTask[] }>('POST', '/v1/tasks/ready', {
        projectId: connection.projectId,
      });
      return { promoted: r.promoted.map(mapTask) };
    },

    conflicts: (opts?: {
      state?: ConflictState;
      severity?: ConflictSeverity;
      kind?: ConflictKind;
      repoId?: string;
      limit?: number;
    }) => get<{ conflicts: ConflictCard[] }>(`/v1/conflicts?${buildQuery(opts ?? {})}`),
    conflict: (id: string) =>
      get<{ conflict: ConflictCard }>(`/v1/conflicts/${encodeURIComponent(id)}?${project}`),
    conflictHistory: (id: string) =>
      get<{ history: ConflictHistoryEvent[] }>(
        `/v1/conflicts/${encodeURIComponent(id)}/history?${project}`,
      ),
    resolveConflict: (id: string, note?: string) =>
      send<{ conflict: ConflictCard }>(
        'POST',
        `/v1/conflicts/${encodeURIComponent(id)}/resolve`,
        { projectId: connection.projectId, ...(note ? { note } : {}) },
      ),
    dismissConflict: (id: string, note?: string) =>
      send<{ conflict: ConflictCard }>(
        'POST',
        `/v1/conflicts/${encodeURIComponent(id)}/dismiss`,
        { projectId: connection.projectId, ...(note ? { note } : {}) },
      ),

    async validationRuns(opts?: {
      repoId?: string;
      taskId?: string;
      state?: ValidationRunState;
      until?: string;
      limit?: number;
    }): Promise<{ runs: ValidationRun[] }> {
      const r = await get<{ runs: ValidationRun[] }>(
        `/v1/validation/runs?${buildQuery(opts ?? {})}`,
      );
      return { runs: r.runs.map(mapServerRun) };
    },
    async validationRun(runId: string): Promise<{ run: ValidationRun }> {
      const r = await get<{ run: ValidationRun }>(
        `/v1/validation/runs/${encodeURIComponent(runId)}?${project}`,
      );
      return { run: mapServerRun(r.run) };
    },

    mergeEntries: (opts?: { repoId?: string; state?: MergeState; limit?: number }) =>
      get<{ entries: MergeQueueEntry[] }>(`/v1/merge/entries?${buildQuery(opts ?? {})}`),
    enqueueMerge: (input: TeamEnqueueMergeInput) =>
      send<{ entry: MergeQueueEntry }>('POST', '/v1/merge/enqueue', {
        projectId: connection.projectId,
        ...input,
      }),
    mergeLease: (repoId: string) =>
      get<{ lease: ExecutorLease | null }>(`/v1/merge/lease?${buildQuery({ repoId })}`),
    requeueMerge: (entryId: string) =>
      send<{ entry: MergeQueueEntry }>(
        'POST',
        `/v1/merge/entries/${encodeURIComponent(entryId)}/requeue`,
        { projectId: connection.projectId },
      ),

    healthBaselines: (opts?: { repoId?: string; state?: string; limit?: number }) =>
      get<{ baselines: HealthBaseline[] }>(`/v1/health/baselines?${buildQuery(opts ?? {})}`),
    latestBaseline: (repoId: string, branch: string) =>
      get<{ baseline: HealthBaseline | null }>(
        `/v1/health/baselines/latest?${buildQuery({ repoId, branch })}`,
      ),
    establishBaseline: (input: {
      repo_id: string;
      branch: string;
      commit_oid: string;
      validation_run_id?: string;
      check_results_summary?: Record<string, unknown>;
    }) =>
      send<{ baseline: HealthBaseline }>('POST', '/v1/health/baselines', {
        projectId: connection.projectId,
        ...input,
      }),
    healthRegressions: (opts?: { repoId?: string; state?: string; limit?: number }) =>
      get<{ regressions: Regression[] }>(`/v1/health/regressions?${buildQuery(opts ?? {})}`),
    recordRegression: (input: {
      repo_id: string;
      baseline_id: string;
      failing_checks: FailingCheck[];
      changes?: SuspectChange[];
    }) =>
      send<{ regression: Regression }>('POST', '/v1/health/regressions', {
        projectId: connection.projectId,
        ...input,
      }),
    attributeRegression: (regressionId: string, changes: SuspectChange[]) =>
      send<{ suspects: RankedSuspect[] }>(
        'POST',
        `/v1/health/regressions/${encodeURIComponent(regressionId)}/attribute`,
        { projectId: connection.projectId, changes },
      ),
    confirmRegression: (
      regressionId: string,
      input: { confirmed_change_id: string; revert_oid?: string },
    ) =>
      send<{ regression: Regression }>(
        'POST',
        `/v1/health/regressions/${encodeURIComponent(regressionId)}/confirm`,
        { projectId: connection.projectId, ...input },
      ),

    webhooks: (limit?: number) =>
      get<{ webhooks: WebhookInfo[] }>(`/v1/admin/webhooks?${buildQuery({ limit })}`),
    createWebhook: (input: {
      endpoint: string;
      kinds?: string[];
      enabled?: boolean;
      eventTypes?: string[];
    }) =>
      send<{ webhook: WebhookInfo; signing_secret: string }>('POST', '/v1/admin/webhooks', {
        projectId: connection.projectId,
        ...input,
      }),
    updateWebhook: (
      id: string,
      patch: { endpoint?: string; kinds?: string[]; enabled?: boolean },
    ) =>
      send<{ webhook: WebhookInfo }>('PATCH', `/v1/admin/webhooks/${encodeURIComponent(id)}`, {
        projectId: connection.projectId,
        ...patch,
      }),
    rotateWebhook: (id: string) =>
      send<{ webhook: WebhookInfo; signing_secret: string }>(
        'POST',
        `/v1/admin/webhooks/${encodeURIComponent(id)}/rotate?${project}`,
      ),
    revokeWebhook: (id: string) =>
      send<{ ok: boolean; id: string }>(
        'DELETE',
        `/v1/admin/webhooks/${encodeURIComponent(id)}?${project}`,
      ),
    webhookDeliveries: (id: string, limit?: number) =>
      get<{ deliveries: WebhookDeliveryInfo[] }>(
        `/v1/admin/webhooks/${encodeURIComponent(id)}/deliveries?${buildQuery({ limit })}`,
      ),
    webhookDelivery: (deliveryId: string) =>
      get<{ delivery: WebhookDeliveryInfo; attempts: WebhookDeliveryAttemptInfo[] }>(
        `/v1/admin/webhook-deliveries/${encodeURIComponent(deliveryId)}?${project}`,
      ),

    notifications: (state?: NotificationState) =>
      get<{ notifications: Notification[] }>(
        `/v1/notifications?${project}${state ? `&state=${state}` : ''}`,
      ),
    setNotificationState: (id: string, state: NotificationState) =>
      send<{ notification: Notification }>('POST', `/v1/notifications/${id}/state`, {
        projectId: connection.projectId,
        state,
      }),
    members: () => get<{ members: DirectoryEntry[] }>(`/v1/members?${project}`),
    retentionStatus: () => get<RetentionStatus>(`/v1/retention/status?${project}`),
    retentionPreview: (cutoff: string, batchLimit: number) =>
      send<RetentionPreview>('POST', '/v1/retention/preview', {
        projectId: connection.projectId,
        cutoff,
        batchLimit,
      }),
    retentionApply: (preview: RetentionPreview, runId: string) =>
      send<RetentionResult>('POST', '/v1/retention/apply', {
        projectId: connection.projectId,
        runId,
        fingerprint: preview.fingerprint,
        cutoff: preview.cutoff,
        policy: preview.policy,
        confirm: true,
      }),
  };
}

export type TeamClient = ReturnType<typeof teamClient>;
