export interface AgentInfo {
  provider: string;
  adapter?: string;
  model?: string;
}

export type Actor = { user_id: string; agent: AgentInfo | null } | { system: string };

/** Wire-format event envelope (protocol v1) as served by the local API. */
export interface WeftEvent {
  event_id: string;
  v: number;
  device_id: string;
  project_id: string;
  repo_id?: string;
  session_id?: string;
  provider_session_id?: string;
  task_id?: string;
  seq?: number;
  global_seq?: number;
  ts: string;
  type: string;
  actor: Actor;
  privacy: string;
  payload: Record<string, unknown>;
  received_at?: string;
  rowid?: number;
}

export interface Session {
  session_id: string;
  device_id: string;
  provider_id: string | null;
  provider_session_id: string;
  task_id: string | null;
  developer_id: string | null;
  cwd: string | null;
  status: string;
  started_at: string;
  ended_at: string | null;
  model: string | null;
  prompt_summary: string | null;
  fidelity: string;
}

export type TaskPriority = 'P0' | 'P1' | 'P2' | 'P3';

export interface FieldConflict {
  current: unknown;
  incoming: unknown;
  base_version: number;
  detected_at_version: number;
}

/** Unresolved same-field edits keyed by column; both values preserved. */
export type EditConflict = Record<string, FieldConflict>;

export interface Task {
  task_id: string;
  project_id: string;
  repo_id: string | null;
  number: number | null;
  title: string;
  description: string | null;
  acceptance_criteria?: string[];
  validation_requirements?: Record<string, unknown> | string | null;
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
  /** Null for server snapshots, which expose no modification time. */
  updated_at: string | null;
}

export interface TaskFields {
  title?: string;
  description?: string | null;
  acceptanceCriteria?: string[] | string | null;
  priority?: TaskPriority;
  expectedModules?: string[] | null;
  expectedFiles?: string[] | null;
  branch?: string | null;
}

export type TaskClaimResult =
  | { ok: true; task: Task; provisional: boolean }
  | { ok: false; reason: string; version: number; winner_claimant: Actor | null };

export interface CompletionClaim {
  id: string;
  task_id: string;
  session_id: string | null;
  claimed_at: string;
  claim_text: string | null;
  evidence_state: string;
}

export interface TaskComment {
  id: string;
  task_id: string;
  author: Actor | string;
  body: string;
  ts: string;
}

export type WorktreeState = 'active' | 'quarantined' | 'discarded' | 'removed';

export interface Worktree {
  worktree_id: string;
  repo_id: string;
  task_id: string;
  branch: string;
  path: string;
  base_oid: string | null;
  device_id: string;
  wip_ref: string;
  quarantine: boolean;
  locked: boolean;
  owner_pid: number | null;
  state: WorktreeState;
  created_at: string;
  discarded_at: string | null;
}

export interface Repo {
  repo_id: string;
  name: string;
  root_path: string;
  remote_url: string | null;
  default_branch: string | null;
  head_oid: string | null;
  wip_ref: string;
  watcher_backend: string;
  last_scan_at: string | null;
  last_wip_oid: string | null;
  state: string;
}

export interface Bootstrap {
  device_id: string;
  project_id: string;
  user_id: string;
  hook_secret: string;
  mode: string;
  protocol_version: number;
}

/** Which backend the UI is connected to: the local daemon or a team server. */
export type Mode = 'local' | 'team';

/** Primary center workspace view. */
export type WorkspaceView = 'stream' | 'changes' | 'conflicts' | 'validation' | 'merge';

/** Persisted team-server connection (server origin + project-scoped API token). */
export interface TeamConnection {
  serverUrl: string;
  token: string;
  projectId: string;
}

export type NotificationState = 'inbox' | 'saved' | 'done';

/** Server inbox card (mirrors NotificationSnapshot). */
export interface Notification {
  id: string;
  user_id: string;
  project_id: string;
  kind: string;
  title: string;
  body: string | null;
  subject_type: string | null;
  subject_id: string | null;
  state: NotificationState;
  created_at: string;
}

/** Read-scoped team directory entry for developer attribution. */
export interface DirectoryEntry {
  userId: string;
  displayName: string;
  role: string;
}

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface RetentionPolicy {
  version: 'retention-allowlist-v1';
  cutoff: string;
  batchLimit: number;
  allowlist: string[];
}

export interface RetentionPreview {
  sequenceKind: 'rowid' | 'global_seq';
  projectId: string | null;
  cutoff: string;
  policy: RetentionPolicy;
  policyVersion: string;
  allowlist: string[];
  dryRun: boolean;
  batchLimit: number;
  eligibleRows: number;
  eligiblePayloadBytes: number;
  selectedRows: number;
  selectedPayloadBytes: number;
  remainingAfterBatch: number;
  exclusions: {
    protectedCoordination: number;
    protectedUnknown: number;
    protectedOrNonAllowlisted: number;
    protectedReceipts: number;
    tooNew: number;
  };
  summaryCount: number;
  rangeCount: number;
  ranges: { sequenceKind: string; seqStart: number; seqEnd: number }[];
  fingerprint: string;
  generatedAt: string;
  measurements: {
    payloadBytes: { value: number | null; label: string; scope: string };
    storedTupleEstimateBytes: { value: number | null; label: string; scope: string };
    allocatedRelationBytes: { value: number | null; label: string; scope: string };
    freePagesBytes: { value: number | null; label: string; scope: string };
  };
}

export interface RetentionResult extends RetentionPreview {
  runId: string;
  committed: true;
  committedAt: string;
  idempotent: boolean;
  summaryEventIds: string[];
}

export interface RetentionStatus {
  policyVersion: string;
  allowlist: string[];
  defaultTelemetryDays: number;
  batchLimit: number;
  scheduler: {
    enabled?: boolean;
    running?: boolean;
    destructiveApply: false;
    partitionAutomation?: {
      enabled: boolean;
      running: boolean;
      lastRunAt: string | null;
      nextRunAt: string | null;
    };
  };
  exactCounts: {
    events: number;
    coordinationEvents: number;
    receipts: number;
    summaries: number;
    ranges: number;
    completedRuns: number;
  };
  lastRun: { runId: string; completedAt: string; selectedCount: number } | null;
  outbox?: { pending: number; coordinationPending: number; backpressure: boolean };
  partitions: null | {
    current: string;
    next: string;
    retained: string[];
    defaultRetained: boolean;
    destructiveOperations: false;
  };
  byteMetrics: RetentionPreview['measurements'];
  limitations: string[];
}

export interface CompactionNotice {
  sequenceKind: 'rowid' | 'global_seq';
  seqStart: number;
  seqEnd: number;
  runId?: string;
  summaryEventId?: string | null;
  receivedAt: number;
}

export type RepoChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';

export interface RepoChange {
  path: string;
  change_kind: RepoChangeKind;
  added: number;
  removed: number;
  bytes: number;
  binary: boolean;
  old_path?: string;
}

export interface RepoChangesResponse {
  repo_id?: string;
  ref?: string;
  base_ref?: string;
  worktree_id?: string;
  changes: RepoChange[];
}

export interface DiffLine {
  kind: 'context' | 'add' | 'del';
  content: string;
  old_line: number | null;
  new_line: number | null;
}

export interface DiffHunk {
  header: string;
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  lines: DiffLine[];
}

export interface RepoDiff {
  repo_id: string;
  path: string;
  ref: string;
  base_ref: string;
  bytes: number;
  line_only: boolean;
  too_large: boolean;
  binary: boolean;
  hunks: DiffHunk[];
  raw_excerpt?: string;
}

export interface RevertCommitResult {
  ok: boolean;
  commit_oid?: string;
  revert_oid?: string;
  wip?: unknown;
  worktree_id?: string;
  conflicted_paths?: string[];
  message?: string;
}

export type ConflictKind =
  | 'textual'
  | 'file_overlap'
  | 'symbol_overlap'
  | 'signature_impact'
  | 'contract'
  | 'schema';

export type ConflictSeverity = 'info' | 'warning' | 'blocking';
export type ConflictState = 'open' | 'resolved' | 'dismissed';

export interface GateResult {
  task_id: string;
  branch: string;
  clean: boolean;
  tree_oid: string | null;
  conflicted_paths: string[];
  error: string | null;
}

export interface DetectedConflict {
  canonical_key: string;
  kind: ConflictKind;
  severity: ConflictSeverity;
  task_ids: string[];
  paths: string[];
  branch_a: string | null;
  branch_b: string | null;
}

export interface ConflictDetectionResult {
  repo_id: string;
  base_ref: string;
  base_oid: string | null;
  epoch: number;
  gate: GateResult[];
  conflicts: DetectedConflict[];
}

export interface SymbolOverlapDetail {
  file_path: string;
  name: string;
  kind: string;
  container: string;
  change_a: string;
  change_b: string;
  signature_a: string | null;
  signature_b: string | null;
}

export interface SymbolOverlap {
  canonical_key: string;
  task_ids: string[];
  branch_a: string;
  branch_b: string;
  paths: string[];
  symbols: SymbolOverlapDetail[];
  severity: ConflictSeverity;
}

export interface SignatureImpact {
  canonical_key: string;
  task_id: string;
  branch: string;
  file_path: string;
  name: string;
  kind: string;
  container: string;
  old_signature: string | null;
  new_signature: string | null;
  callers: { file_path: string; from_symbol: string; line: number }[];
  affected_task_ids: string[];
  precision: 'name_based';
  severity: ConflictSeverity;
}

export interface OverlapResult {
  repo_id: string;
  base_ref: string;
  base_oid: string | null;
  epoch: number;
  overlaps: SymbolOverlap[];
  impacts: SignatureImpact[];
  conflicts: DetectedConflict[];
  indexed_branches: number;
  cached_branches: number;
  emitted: number;
  duration_ms: number;
}

export interface ConflictCard {
  id: string;
  project_id: string;
  canonical_key: string;
  repo_id: string;
  kind: ConflictKind;
  task_ids: string[];
  branch_a: string | null;
  branch_b: string | null;
  paths: string[];
  symbol_ids: string[];
  evidence: Record<string, unknown>[];
  detection_epoch: number;
  severity: ConflictSeverity;
  state: ConflictState;
  resolved_by: string | null;
  reopen_count: number;
  created_at: string;
  last_detected_at: string | null;
  resolved_at: string | null;
}

export interface ConflictHistoryEvent {
  id: number;
  conflict_id: string;
  type: string;
  actor: Actor;
  payload: Record<string, unknown>;
  detection_epoch: number;
  ts: string;
}

export type ValidationTrigger = 'task' | 'queue' | 'manual' | 'baseline';
export type ValidationSelection = 'full' | 'affected';
export type ValidationRunState = 'running' | 'passed' | 'failed' | 'error';
export type Independence = 'self' | 'independent';

export interface CheckEvidence {
  check_id: string;
  command_display: string;
  exit_code: number | null;
  duration_ms: number;
  log_digest: string;
  log_excerpt: string;
  selection: ValidationSelection;
  newly_failing?: boolean;
  timed_out?: boolean;
  truncated?: boolean;
}

export interface ValidationRun {
  id: string;
  run_id?: string;
  project_id?: string;
  repo_id: string;
  task_id: string | null;
  trigger: ValidationTrigger;
  candidate_oid: string | null;
  tree_oid: string | null;
  runner_device_id: string | null;
  claimant_device_id: string | null;
  state: ValidationRunState;
  started_at: string;
  finished_at: string | null;
  input_hash: string | null;
  independence: Independence;
  cache_hit: boolean;
  checks: CheckEvidence[];
}

export interface ValidationCheckConfig {
  check_id: string;
  command: string;
  args: string[];
  timeoutMs?: number;
  selection: ValidationSelection;
}

export interface DaemonConfigSummary {
  mode: string;
  privacy: { syncScope: string; redactSecrets: boolean };
  hooks: { host: string; port: number };
  validation: {
    concurrency?: number | null;
    timeoutMs: number;
    outputCapBytes: number;
    excerptBytes: number;
    checks: ValidationCheckConfig[];
  };
  retention: { telemetryDays: number; schedulerEnabled: boolean; batchLimit: number };
  resolver: {
    enabled: boolean;
    maxMemoryMb?: number;
    idleTimeoutMs?: number;
    requestTimeoutMs?: number;
  };
  recap: {
    enabled: boolean;
    endpoint?: string | null;
    model?: string | null;
    maxChars?: number;
    timeoutMs?: number;
  };
}

export interface AdapterManifest {
  provider: string;
  adapter: string;
  version: string;
  fidelity: 'high' | 'medium' | 'low';
  transport: ('http' | 'command' | 'sse')[];
  enforcement: { preToolUse: boolean; mode: 'sync' | 'async' | 'none'; hardBlock: boolean };
  emittedTypes: string[];
}

export type ContractTool = 'oasdiff' | 'buf' | 'squawk' | 'prisma' | 'custom';

export interface ContractGateConfig {
  gate_id: string;
  tool: ContractTool;
  command: string;
  args?: string[];
  blocking?: boolean;
  timeoutMs?: number;
}

export interface ContractGateResult {
  gate_id: string;
  tool: ContractTool;
  exit_code: number | null;
  breaking: boolean;
  blocking: boolean;
  duration_ms: number;
  log_excerpt: string;
  timed_out: boolean;
}

export interface ContractGatesResponse {
  repo_id: string;
  results: ContractGateResult[];
  ok: boolean;
  blocking: ContractGateResult[];
  passed: ContractGateResult[];
}

export interface AffectedTestsResponse {
  repo_id: string;
  changed_paths: string[];
  affected_tests: string[];
}

export interface HandoffTask {
  id: string;
  title: string;
  state: string;
  version: number;
  branch: string | null;
  description?: string | null;
  acceptance_criteria?: string[];
  expected_files?: string[];
}

export interface HandoffClaim {
  id: string;
  claimed_at: string;
  claim_text: string | null;
  evidence_state: string;
}

export interface HandoffReservation {
  key: string;
  path_glob: string;
  mode: 'soft' | 'hard';
  holder_task_id: string | null;
  holder_device_id: string;
  expires_at: string | null;
  grace_until: string | null;
  state: 'active' | 'released';
}

export interface HandoffValidation {
  id: string;
  task_id: string | null;
  candidate_oid: string | null;
  tree_oid?: string | null;
  state: ValidationRunState;
  started_at: string;
  finished_at: string | null;
  independence?: Independence;
  checks?: {
    check_id: string;
    exit_code: number | null;
    selection: string;
    log_digest?: string;
  }[];
}

export interface HandoffChange {
  event_id: string;
  type: string;
  path: string;
  change_kind: string;
  occurred_at: string;
  task_attributed: boolean;
}

export interface HandoffSourceCoverage {
  task: 'authoritative' | 'local' | 'cache' | 'unavailable';
  claims: 'authoritative' | 'local' | 'unavailable';
  reservations: 'server' | 'local_events' | 'unavailable';
  validation: 'server' | 'local' | 'unavailable';
  changes: 'server_events' | 'local_events';
  history_complete: boolean;
  reasons: string[];
}

export interface HandoffBundle {
  schema_version: number;
  as_of: string;
  recent_since: string | null;
  task: HandoffTask | null;
  completion_claims: HandoffClaim[];
  reservations: HandoffReservation[];
  validation: HandoffValidation[];
  recent_changes: HandoffChange[];
  coverage: HandoffSourceCoverage;
  digest: string;
}

export interface RecapResult {
  status: 'generated' | 'unavailable';
  text: string;
  generated_by: 'external_provider';
  authoritative: false;
}

export interface HandoffResult {
  task_id: string;
  generated_at: string;
  bundle: HandoffBundle;
  text: string;
  recap: RecapResult | null;
}

export type MergeState = 'queued' | 'testing' | 'merged' | 'ejected';

export interface MergeQueueEntry {
  id: string;
  project_id: string;
  repo_id: string;
  task_id: string;
  position: number;
  state: MergeState;
  branch: string | null;
  candidate_oid: string | null;
  target_branch: string;
  speculative_tree_oid: string | null;
  base_oid: string | null;
  push_precondition_oid: string | null;
  validation_run_id: string | null;
  merged_oid: string | null;
  ejected_reason: string | null;
  executor_device_id: string | null;
  claimant_device_id: string | null;
  lease_epoch: number;
  attempts: number;
  created_at: string;
}

export interface ExecutorLease {
  project_id: string;
  repo_id: string;
  holder_device_id: string | null;
  lease_epoch: number;
  expires_at: string | null;
  renewed_at: string | null;
  grace_until: string | null;
  state: 'idle' | 'held';
}

export type MergeTickOutcome =
  | { status: 'not_executor' }
  | { status: 'idle' }
  | { status: 'merged'; entryId: string; mergedOid: string; treeOid: string }
  | { status: 'ejected'; entryId: string; reason: string };

export interface FailingCheck {
  check_id: string;
  paths: string[];
}

export interface SuspectChange {
  oid: string;
  subject: string;
  author_name: string;
  authored_at: string;
  paths: string[];
  task_id?: string;
}

export interface RankedSuspect {
  rank: number;
  oid: string;
  task_id: string | null;
  subject: string;
  author_name: string;
  overlap: number;
  matched_paths: string[];
  score: number;
}

export type RevertTestResult =
  | {
      repo_id?: string;
      confirmed: true;
      revertOid: string;
      runId: string;
      revertedPaths: string[];
    }
  | {
      repo_id?: string;
      confirmed: false;
      reason: 'conflict' | 'error' | 'validation_failed';
      conflictedPaths?: string[];
      revertOid?: string;
      runId?: string;
      state?: string;
    };

export interface HealthBaseline {
  id: string;
  project_id: string;
  repo_id: string;
  branch: string;
  commit_oid: string;
  state: string;
  validation_run_id: string | null;
  check_results_summary: Record<string, unknown> | null;
  established_at: string;
}

export interface Regression {
  id: string;
  project_id: string;
  repo_id: string;
  baseline_id: string;
  failure_fingerprint: string;
  state: string;
  failing_checks: FailingCheck[] | null;
  suspected_changes: RankedSuspect[] | null;
  confirmed_change_id: string | null;
  revert_oid: string | null;
  first_seen: string;
  confirmed_at: string | null;
}

export interface WebhookInfo {
  id: string;
  project_id: string;
  endpoint: string;
  secret_version: number;
  enabled: boolean;
  revoked: boolean;
  revoked_at: string | null;
  event_types: string[];
  kinds: string[];
  created_at: string;
  updated_at: string;
  created_by: string | null;
}

export interface WebhookDeliveryInfo {
  id: string;
  project_id: string;
  webhook_id: string;
  notification_id: string;
  event_id: string;
  event_type: string;
  kind: string;
  state: string;
  attempt_count: number;
  next_attempt_at: string | null;
  lease_until: string | null;
  last_attempt_at: string | null;
  last_http_status: number | null;
  error_class: string | null;
  error_excerpt: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface WebhookDeliveryAttemptInfo {
  delivery_id: string;
  attempt_no: number;
  started_at: string;
  finished_at: string | null;
  outcome: string;
  http_status: number | null;
  error_class: string | null;
  error_excerpt: string | null;
  secret_version: number;
}

/** Type guard for system actors. */
export function isSystemActor(actor: Actor): actor is { system: string } {
  return 'system' in actor;
}

/** Short display label for an actor. */
export function actorLabel(actor: Actor): string {
  if (isSystemActor(actor)) return 'system';
  return actor.agent ? actor.agent.provider : 'developer';
}

/** Safe payload string accessor (payload is untrusted additive JSON). */
export function str(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' ? value : undefined;
}

/** Safe payload number accessor. */
export function num(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key];
  return typeof value === 'number' ? value : undefined;
}

export type TaskState =
  | 'backlog'
  | 'ready'
  | 'claimed'
  | 'in_progress'
  | 'review'
  | 'validation'
  | 'blocked'
  | 'failed'
  | 'completed'
  | 'cancelled';

/** Mirrors the daemon's local lifecycle so the UI offers only legal edges. */
export const TASK_TRANSITIONS: Record<TaskState, readonly TaskState[]> = {
  backlog: ['ready', 'cancelled'],
  ready: ['claimed', 'backlog', 'cancelled'],
  claimed: ['in_progress', 'ready', 'blocked', 'cancelled'],
  in_progress: ['review', 'blocked', 'failed', 'cancelled'],
  review: ['validation', 'in_progress', 'blocked', 'cancelled'],
  validation: ['completed', 'failed', 'in_progress', 'cancelled'],
  blocked: ['ready', 'in_progress', 'cancelled'],
  failed: ['ready', 'in_progress', 'cancelled'],
  completed: ['ready'],
  cancelled: ['ready'],
};

/** Valid next task states for the given current state. */
export function nextStates(state: string): readonly TaskState[] {
  return TASK_TRANSITIONS[state as TaskState] ?? [];
}

export const TASK_STATE_COLOR: Record<string, string> = {
  backlog: '#8b949e',
  ready: '#4493f8',
  claimed: '#79c0ff',
  in_progress: '#d29922',
  review: '#a371f7',
  validation: '#56d364',
  blocked: '#f85149',
  failed: '#f85149',
  completed: '#3fb950',
  cancelled: '#6e7681',
};

/** Semantic hex color for a task state. */
export function taskStateColor(state: string): string {
  return TASK_STATE_COLOR[state] ?? '#8b949e';
}

/** Semantic hex color for a task priority. */
export function priorityColor(priority: string): string {
  switch (priority) {
    case 'P0':
      return '#f85149';
    case 'P1':
      return '#d29922';
    case 'P2':
      return '#4493f8';
    default:
      return '#8b949e';
  }
}

/** Semantic hex color for a conflict severity. */
export function conflictSeverityColor(severity: string): string {
  switch (severity) {
    case 'blocking':
      return '#f85149';
    case 'warning':
      return '#d29922';
    case 'info':
      return '#4493f8';
    default:
      return '#8b949e';
  }
}

/** Semantic hex color for a validation run state. */
export function validationStateColor(state: string): string {
  switch (state) {
    case 'passed':
      return '#3fb950';
    case 'failed':
    case 'error':
      return '#f85149';
    case 'running':
      return '#d29922';
    default:
      return '#8b949e';
  }
}

/** Semantic hex color for a merge queue entry state. */
export function mergeStateColor(state: string): string {
  switch (state) {
    case 'merged':
      return '#3fb950';
    case 'ejected':
      return '#f85149';
    case 'testing':
      return '#a371f7';
    case 'queued':
      return '#4493f8';
    default:
      return '#8b949e';
  }
}
