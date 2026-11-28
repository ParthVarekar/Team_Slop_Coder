import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../api/client.js';
import { teamClient } from '../api/team.js';
import { useStore } from '../store/useStore.js';
import {
  actorLabel,
  isSystemActor,
  nextStates,
  priorityColor,
  taskStateColor,
  validationStateColor,
  type CompletionClaim,
  type HandoffResult,
  type Notification,
  type NotificationState,
  type Task,
  type TaskComment,
  type TaskFields,
  type TaskPriority,
  type ValidationRun,
  type WeftEvent,
  type Worktree,
} from '../lib/types.js';
import {
  authorName,
  categoryColor,
  categoryLabel,
  categoryOf,
  formatClock,
  formatDuration,
  formatRelative,
  notificationKindColor,
  notificationKindLabel,
  shortId,
} from '../lib/format.js';
import { CloseIcon } from './icons.js';

const FIELD_INPUT =
  'w-full rounded border border-line bg-canvas-inset px-2 py-1 text-xs text-fg outline-none focus:border-accent';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[10px] uppercase tracking-wide text-fg-subtle">{label}</dt>
      <dd className="break-words text-[12px] text-fg">{children}</dd>
    </div>
  );
}

function IdLink({ id, onClick }: { id: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="font-mono text-[11px] text-accent hover:underline"
      title={id}
    >
      {shortId(id)}
    </button>
  );
}

function SectionHeading({ title, badge }: { title: string; badge?: ReactNode }) {
  return (
    <div className="mb-1.5 flex items-center gap-2">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-fg-subtle">
        {title}
      </span>
      {badge}
    </div>
  );
}

function EventDetail({ event }: { event: WeftEvent }) {
  const setFilter = useStore((s) => s.setFilter);
  const selectSession = useStore((s) => s.selectSession);
  const selectTask = useStore((s) => s.selectTask);
  const category = categoryOf(event.type);
  const color = categoryColor(category);

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <span
          className="mb-2 inline-block rounded px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide"
          style={{ color, backgroundColor: '#ffffff0d' }}
        >
          {categoryLabel(category)}
        </span>
        <div className="break-words font-mono text-[13px] font-semibold text-fg">{event.type}</div>
        <div className="mt-1 font-mono text-[11px] text-fg-subtle">
          {new Date(event.ts).toLocaleString()} · {formatClock(event.ts)}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3">
        <Field label="Actor">
          {actorLabel(event.actor)}
          {!isSystemActor(event.actor) && event.actor.agent?.model && (
            <span className="block text-[11px] text-fg-muted">{event.actor.agent.model}</span>
          )}
        </Field>
        <Field label="Privacy">
          <span className="rounded bg-canvas-inset px-1.5 py-0.5 text-[10px] uppercase">
            {event.privacy}
          </span>
        </Field>
        <Field label="Event ID">
          <span className="font-mono text-[11px] text-fg-muted" title={event.event_id}>
            {shortId(event.event_id)}
          </span>
        </Field>
        <Field label="Sequence">{event.seq ?? '—'}</Field>
        {event.session_id && (
          <Field label="Session">
            <IdLink id={event.session_id} onClick={() => selectSession(event.session_id!)} />
          </Field>
        )}
        {event.repo_id && (
          <Field label="Repo">
            <IdLink id={event.repo_id} onClick={() => setFilter({ repo: event.repo_id! })} />
          </Field>
        )}
        {event.task_id && (
          <Field label="Task">
            <IdLink id={event.task_id} onClick={() => selectTask(event.task_id!)} />
          </Field>
        )}
        {event.rowid !== undefined && <Field label="Row ID">{event.rowid}</Field>}
      </dl>

      <div>
        <div className="mb-1 text-[10px] uppercase tracking-wide text-fg-subtle">Payload</div>
        <pre className="max-h-[40vh] overflow-auto rounded-md border border-line bg-canvas-inset p-3 font-mono text-[11px] leading-relaxed text-fg-muted">
          {JSON.stringify(event.payload, null, 2)}
        </pre>
      </div>
    </div>
  );
}

function TaskEditForm({
  task,
  busy,
  onSave,
  onCancel,
}: {
  task: Task;
  busy: boolean;
  onSave: (fields: TaskFields) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? '');
  const [branch, setBranch] = useState(task.branch ?? '');
  const [priority, setPriority] = useState<TaskPriority>(
    (['P0', 'P1', 'P2', 'P3'].includes(task.priority) ? task.priority : 'P2') as TaskPriority,
  );
  const [expectedFilesText, setExpectedFilesText] = useState(
    (task.expected_files ?? []).join('\n'),
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const files = expectedFilesText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    await onSave({
      title: title.trim(),
      description: description.trim() ? description : null,
      branch: branch.trim() ? branch.trim() : null,
      priority,
      expectedFiles: files,
    });
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-2.5 rounded-md border border-line bg-canvas-subtle p-3"
    >
      <label className="flex flex-col gap-1">
        <span className="text-[10px] uppercase tracking-wide text-fg-subtle">Title</span>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className={FIELD_INPUT}
          required
        />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] uppercase tracking-wide text-fg-subtle">Priority</span>
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as TaskPriority)}
            className={FIELD_INPUT}
          >
            <option value="P0">P0</option>
            <option value="P1">P1</option>
            <option value="P2">P2</option>
            <option value="P3">P3</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] uppercase tracking-wide text-fg-subtle">Branch</span>
          <input
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder="weft/task/…"
            className={`${FIELD_INPUT} font-mono`}
          />
        </label>
      </div>
      <label className="flex flex-col gap-1">
        <span className="text-[10px] uppercase tracking-wide text-fg-subtle">Description</span>
        <textarea
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className={FIELD_INPUT}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-[10px] uppercase tracking-wide text-fg-subtle">
          Expected files (one per line or comma-separated)
        </span>
        <textarea
          rows={2}
          value={expectedFilesText}
          onChange={(e) => setExpectedFilesText(e.target.value)}
          placeholder="src/auth.ts"
          className={`${FIELD_INPUT} font-mono`}
        />
      </label>
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded px-2 py-1 text-[11px] text-fg-muted hover:text-fg"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={busy || !title.trim()}
          className="rounded bg-accent-emphasis px-2.5 py-1 text-[11px] font-medium text-white hover:bg-accent disabled:opacity-40"
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}

function EditConflictSection({
  task,
  busy,
  onResolve,
}: {
  task: Task;
  busy: boolean;
  onResolve: (fields: TaskFields) => Promise<void>;
}) {
  const conflicts = task.edit_conflict;
  if (!conflicts || Object.keys(conflicts).length === 0) return null;

  const toTaskField = (col: string, val: unknown): TaskFields => {
    switch (col) {
      case 'title':
        return { title: String(val ?? '') };
      case 'description':
        return { description: val == null ? null : String(val) };
      case 'branch':
        return { branch: val == null ? null : String(val) };
      case 'priority':
        return { priority: String(val ?? 'P2') as TaskPriority };
      case 'expected_files':
        return { expectedFiles: Array.isArray(val) ? val.map(String) : [] };
      case 'expected_modules':
        return { expectedModules: Array.isArray(val) ? val.map(String) : [] };
      case 'acceptance_criteria':
        return { acceptanceCriteria: Array.isArray(val) ? val.map(String) : [] };
      default:
        return {};
    }
  };

  return (
    <div className="rounded-md border border-danger/40 bg-danger/10 p-2.5">
      <div className="mb-1.5 text-[11px] font-semibold text-danger">
        Concurrent edit conflict ({Object.keys(conflicts).length})
      </div>
      <div className="flex flex-col gap-2">
        {Object.entries(conflicts).map(([col, c]) => (
          <div key={col} className="rounded border border-line bg-canvas p-2 text-[11px]">
            <div className="mb-1 font-mono text-[10px] text-fg-subtle">
              {col} (base v{c.base_version} → v{c.detected_at_version})
            </div>
            <div className="mb-1 text-fg-muted">
              Current: <code className="font-mono text-fg">{JSON.stringify(c.current)}</code>
            </div>
            <div className="mb-2 text-fg-muted">
              Incoming: <code className="font-mono text-fg">{JSON.stringify(c.incoming)}</code>
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void onResolve(toTaskField(col, c.current))}
                className="rounded border border-line px-2 py-0.5 text-[10px] text-fg hover:border-accent disabled:opacity-40"
              >
                Keep current
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onResolve(toTaskField(col, c.incoming))}
                className="rounded border border-accent/50 px-2 py-0.5 text-[10px] text-accent hover:bg-accent/10 disabled:opacity-40"
              >
                Accept incoming
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function TaskDetail({ task }: { task: Task }) {
  const mode = useStore((s) => s.mode);
  const connection = useStore((s) => s.connection);
  const repos = useStore((s) => s.repos);
  const tasks = useStore((s) => s.tasks);
  const config = useStore((s) => s.config);
  const selectTask = useStore((s) => s.selectTask);
  const transitionTask = useStore((s) => s.transitionTask);
  const updateTask = useStore((s) => s.updateTask);
  const claimTask = useStore((s) => s.claimTask);
  const releaseTask = useStore((s) => s.releaseTask);
  const resolveTaskEditConflict = useStore((s) => s.resolveTaskEditConflict);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  const [worktrees, setWorktrees] = useState<Worktree[]>([]);
  const [worktreeMsg, setWorktreeMsg] = useState<string | null>(null);

  const [runs, setRuns] = useState<ValidationRun[]>([]);
  const [claims, setClaims] = useState<CompletionClaim[]>([]);
  const [claimText, setClaimText] = useState('');

  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const [newDepId, setNewDepId] = useState('');

  const [handoff, setHandoff] = useState<HandoffResult | null>(null);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);

  const [comments, setComments] = useState<TaskComment[]>([]);
  const [commentBody, setCommentBody] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);

  const team = mode === 'team';
  const activeRepoId = task.repo_id ?? repos[0]?.repo_id ?? null;
  const transitions = nextStates(task.state);
  const hasPassingRun = runs.some((r) => r.state === 'passed');

  const loadMeta = useCallback(async () => {
    try {
      if (team && connection) {
        const client = teamClient(connection);
        const [runsRes, claimsRes, depsRes, commentsRes] = await Promise.allSettled([
          client.validationRuns({ taskId: task.task_id, limit: 10 }),
          client.taskClaims(task.task_id),
          client.taskDependencies(task.task_id),
          client.taskComments(task.task_id),
        ]);
        if (runsRes.status === 'fulfilled') setRuns(runsRes.value.runs);
        if (claimsRes.status === 'fulfilled') setClaims(claimsRes.value.claims);
        if (depsRes.status === 'fulfilled') setDependsOn(depsRes.value.dependsOn);
        if (commentsRes.status === 'fulfilled') setComments(commentsRes.value.comments);
        setWorktrees([]);
      } else {
        const [runsRes, claimsRes, commentsRes, wtRes] = await Promise.allSettled([
          api.validationRuns({ task_id: task.task_id, limit: 10 }),
          api.taskClaims(task.task_id),
          api.taskComments(task.task_id),
          activeRepoId ? api.worktrees(activeRepoId) : Promise.resolve({ worktrees: [] }),
        ]);
        if (runsRes.status === 'fulfilled') setRuns(runsRes.value.runs);
        if (claimsRes.status === 'fulfilled') setClaims(claimsRes.value.claims);
        if (commentsRes.status === 'fulfilled') setComments(commentsRes.value.comments);
        if (wtRes.status === 'fulfilled') {
          setWorktrees(wtRes.value.worktrees.filter((w) => w.task_id === task.task_id));
        }
        setDependsOn([]);
      }
    } catch {
      /* individual sections ignore unavailable optional endpoints */
    }
  }, [activeRepoId, connection, task.task_id, team]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!cancelled) await loadMeta();
    })();
    return () => {
      cancelled = true;
    };
  }, [loadMeta]);

  const move = async (to: string) => {
    setBusy(true);
    setError(null);
    try {
      await transitionTask(task.task_id, task.version, to);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (fields: TaskFields) => {
    setBusy(true);
    setError(null);
    try {
      await updateTask(task.task_id, task.version, fields);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClaim = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await claimTask(task.task_id, task.version);
      if (!res.ok) {
        setError(`Claim rejected: ${res.reason}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRelease = async () => {
    setBusy(true);
    setError(null);
    try {
      await releaseTask(task.task_id, task.version);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleProvisionWorktree = async (confirmed: boolean) => {
    if (!activeRepoId) return;
    setBusy(true);
    setWorktreeMsg(null);
    setError(null);
    try {
      await api.provisionWorktree(activeRepoId, {
        task_id: task.task_id,
        confirmed,
        provisional: !confirmed,
      });
      await loadMeta();
      setWorktreeMsg(
        confirmed ? 'Confirmed worktree provisioned.' : 'Provisional worktree created.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleWipWorktree = async (worktreeId: string) => {
    setBusy(true);
    setWorktreeMsg(null);
    setError(null);
    try {
      await api.wipWorktree(worktreeId);
      setWorktreeMsg('WIP snapshot captured.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveWorktree = async (worktreeId: string) => {
    setBusy(true);
    setWorktreeMsg(null);
    setError(null);
    try {
      await api.removeWorktree(worktreeId);
      await loadMeta();
      setWorktreeMsg('Worktree retired (branch & WIP ref preserved).');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunCheck = async () => {
    if (!activeRepoId) return;
    setBusy(true);
    setError(null);
    try {
      await api.runValidation(activeRepoId, {
        task_id: task.task_id,
        trigger: 'task',
        ...(task.branch ? { candidate: task.branch } : {}),
      });
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRecordClaim = async (e: FormEvent) => {
    e.preventDefault();
    if (!claimText.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (team && connection) {
        await teamClient(connection).claimCompletion(task.task_id, claimText.trim());
      } else {
        await api.claimCompletion(task.task_id, claimText.trim());
      }
      setClaimText('');
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAddDep = async () => {
    if (!team || !connection || !newDepId) return;
    setBusy(true);
    setError(null);
    try {
      await teamClient(connection).addTaskDependency(task.task_id, newDepId);
      setNewDepId('');
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveDep = async (depId: string) => {
    if (!team || !connection) return;
    setBusy(true);
    setError(null);
    try {
      await teamClient(connection).removeTaskDependency(task.task_id, depId);
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLoadHandoff = async (withRecap: boolean) => {
    if (team) return;
    setHandoffBusy(true);
    setHandoffError(null);
    try {
      const res = await api.taskHandoff(task.task_id, withRecap ? { recap: true } : undefined);
      setHandoff(res);
    } catch (err) {
      setHandoffError(err instanceof Error ? err.message : String(err));
    } finally {
      setHandoffBusy(false);
    }
  };

  const handleAddComment = async (e: FormEvent) => {
    e.preventDefault();
    if (!commentBody.trim()) return;
    setCommentBusy(true);
    setError(null);
    try {
      if (team && connection) {
        await teamClient(connection).addTaskComment(task.task_id, commentBody.trim());
      } else {
        await api.addTaskComment(task.task_id, commentBody.trim());
      }
      setCommentBody('');
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCommentBusy(false);
    }
  };

  const availableDeps = tasks.filter(
    (t) => t.task_id !== task.task_id && !dependsOn.includes(t.task_id),
  );
  const isClaimed = task.state === 'claimed';
  const canConfirmWorktree = ['claimed', 'in_progress', 'review', 'validation'].includes(
    task.state,
  );

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <div className="mb-1 flex items-center gap-2">
          <span className="font-mono text-[11px] text-fg-subtle">
            {task.number !== null ? `#${task.number}` : shortId(task.task_id)}
          </span>
          <span
            className="rounded px-1.5 py-0.5 text-[10px] font-medium"
            style={{ color: priorityColor(task.priority), backgroundColor: '#ffffff0d' }}
          >
            {task.priority}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            {task.state === 'ready' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleClaim()}
                className="rounded border border-accent/50 px-2 py-0.5 text-[10px] font-medium text-accent hover:bg-accent/10 disabled:opacity-40"
              >
                Claim task
              </button>
            )}
            {isClaimed && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRelease()}
                className="rounded border border-line px-2 py-0.5 text-[10px] text-fg-muted hover:border-attention hover:text-attention disabled:opacity-40"
              >
                Release task
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditing((v) => !v)}
              className="rounded border border-line px-2 py-0.5 text-[10px] text-fg-muted hover:border-accent hover:text-fg"
            >
              {editing ? 'Close edit' : 'Edit'}
            </button>
          </div>
        </div>
        <h3 className="text-[14px] font-semibold leading-snug text-fg">{task.title}</h3>
      </div>

      {editing && (
        <TaskEditForm
          task={task}
          busy={busy}
          onSave={handleSaveEdit}
          onCancel={() => setEditing(false)}
        />
      )}

      <EditConflictSection
        task={task}
        busy={busy}
        onResolve={async (fields) => {
          setBusy(true);
          setError(null);
          try {
            await resolveTaskEditConflict(task.task_id, task.version, fields);
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      />

      <dl className="grid grid-cols-2 gap-3">
        <Field label="State">
          <span
            className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide"
            style={{ color: taskStateColor(task.state), backgroundColor: '#ffffff0d' }}
          >
            {task.state.replace('_', ' ')}
          </span>
        </Field>
        <Field label="Version">{task.version}</Field>
        {task.branch && (
          <Field label="Branch">
            <span className="font-mono text-[11px]">{task.branch}</span>
          </Field>
        )}
        {task.updated_at && <Field label="Updated">{formatClock(task.updated_at)}</Field>}
      </dl>

      {task.description && (
        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wide text-fg-subtle">Description</div>
          <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-fg-muted">
            {task.description}
          </p>
        </div>
      )}

      {task.expected_files && task.expected_files.length > 0 && (
        <div>
          <SectionHeading title="Expected files" />
          <div className="flex flex-wrap gap-1">
            {task.expected_files.map((file) => (
              <span
                key={file}
                className="rounded border border-line bg-canvas-inset px-1.5 py-0.5 font-mono text-[10px] text-fg-muted"
              >
                {file}
              </span>
            ))}
          </div>
        </div>
      )}

      {transitions.length > 0 && (
        <div>
          <div className="mb-1.5 text-[10px] uppercase tracking-wide text-fg-subtle">
            Transition to
          </div>
          <div className="flex flex-wrap gap-1.5">
            {transitions.map((to) => (
              <button
                key={to}
                type="button"
                disabled={busy}
                onClick={() => void move(to)}
                className="rounded-md border border-line bg-canvas-subtle px-2.5 py-1 text-[11px] text-fg hover:border-accent hover:text-accent disabled:opacity-40"
              >
                {to.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger"
        >
          {error}
        </div>
      )}

      {/* Worktrees (local daemon) */}
      {!team && (
        <div className="border-t border-line-muted pt-3">
          <SectionHeading
            title="Worktrees"
            badge={
              activeRepoId && (
                <div className="ml-auto flex gap-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleProvisionWorktree(canConfirmWorktree)}
                    className="rounded border border-line px-1.5 py-0.5 text-[10px] text-fg-muted hover:border-accent hover:text-fg disabled:opacity-40"
                  >
                    {canConfirmWorktree ? 'Provision worktree' : 'Provision provisional'}
                  </button>
                </div>
              )
            }
          />
          {worktreeMsg && <div className="mb-1.5 text-[10px] text-success">{worktreeMsg}</div>}
          {!activeRepoId ? (
            <p className="text-[11px] text-fg-subtle">Register a repository to manage worktrees.</p>
          ) : worktrees.length === 0 ? (
            <p className="text-[11px] text-fg-subtle">No worktree provisioned for this task.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {worktrees.map((w) => (
                <li
                  key={w.worktree_id}
                  className="rounded border border-line-muted bg-canvas-inset p-2 text-[11px]"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-mono text-fg">{w.branch}</span>
                    <span
                      className={`ml-auto rounded px-1 py-0.5 text-[9px] uppercase ${
                        w.quarantine
                          ? 'bg-attention/15 text-attention'
                          : w.state === 'active'
                            ? 'bg-success/15 text-success'
                            : 'bg-canvas-subtle text-fg-subtle'
                      }`}
                    >
                      {w.quarantine ? 'quarantined' : w.state}
                    </span>
                  </div>
                  <div
                    className="mt-1 truncate font-mono text-[10px] text-fg-subtle"
                    title={w.path}
                  >
                    {w.path}
                  </div>
                  {(w.state === 'active' || w.state === 'quarantined') && (
                    <div className="mt-1.5 flex gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleWipWorktree(w.worktree_id)}
                        className="rounded border border-line px-1.5 py-0.5 text-[10px] text-fg-muted hover:text-fg disabled:opacity-40"
                      >
                        Snapshot WIP
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRemoveWorktree(w.worktree_id)}
                        className="rounded border border-line px-1.5 py-0.5 text-[10px] text-fg-muted hover:border-danger hover:text-danger disabled:opacity-40"
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Validation evidence & Completion claims */}
      <div className="border-t border-line-muted pt-3">
        <SectionHeading
          title="Validation evidence"
          badge={
            <span
              className={`ml-auto rounded px-1.5 py-0.5 text-[9px] uppercase ${
                hasPassingRun ? 'bg-success/15 text-success' : 'bg-canvas-subtle text-fg-subtle'
              }`}
            >
              {hasPassingRun ? 'Verified pass' : 'No passing run'}
            </span>
          }
        />
        {!team && activeRepoId && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRunCheck()}
            className="mb-2 rounded border border-line bg-canvas-subtle px-2 py-1 text-[10px] text-fg hover:border-accent disabled:opacity-40"
          >
            Run validation checks
          </button>
        )}
        {runs.length === 0 ? (
          <p className="text-[11px] text-fg-subtle">No validation runs recorded yet.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {runs.slice(0, 5).map((r) => (
              <li
                key={r.id}
                className="rounded border border-line-muted bg-canvas-inset p-2 text-[11px]"
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className="rounded px-1 py-0.5 text-[9px] font-medium uppercase"
                    style={{ color: validationStateColor(r.state), backgroundColor: '#ffffff0d' }}
                  >
                    {r.state}
                  </span>
                  <span className="rounded bg-canvas-subtle px-1 py-0.5 text-[9px] uppercase text-fg-muted">
                    {r.independence === 'independent' ? 'independent' : 'self-run'}
                  </span>
                  {r.cache_hit && (
                    <span className="rounded bg-accent/15 px-1 py-0.5 text-[9px] text-accent">
                      cached
                    </span>
                  )}
                  <span className="ml-auto font-mono text-[10px] text-fg-subtle">
                    {formatRelative(r.started_at)}
                  </span>
                </div>
                {r.checks.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {r.checks.map((c) => (
                      <span
                        key={c.check_id}
                        className="rounded bg-canvas-subtle px-1.5 py-0.5 font-mono text-[10px] text-fg-muted"
                      >
                        {c.check_id}:{c.exit_code ?? 'timeout'} ({formatDuration(c.duration_ms)})
                      </span>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3">
          <SectionHeading
            title="Completion claims (unverified)"
            badge={
              <span className="ml-auto rounded bg-attention/15 px-1.5 py-0.5 text-[9px] uppercase text-attention">
                unverified assertions
              </span>
            }
          />
          <p className="mb-1.5 text-[10px] text-fg-subtle">
            Claims record agent assertions and never mark a task completed without passing evidence.
          </p>
          {claims.length > 0 && (
            <ul className="mb-2 flex flex-col gap-1">
              {claims.map((c) => (
                <li
                  key={c.id}
                  className="rounded border border-attention/30 bg-attention/5 px-2 py-1.5 text-[11px]"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-attention/20 px-1 py-0.5 text-[9px] uppercase text-attention">
                      {c.evidence_state}
                    </span>
                    <span className="ml-auto text-[10px] text-fg-subtle">
                      {formatRelative(c.claimed_at)}
                    </span>
                  </div>
                  {c.claim_text && <div className="mt-1 text-fg-muted">{c.claim_text}</div>}
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={(e) => void handleRecordClaim(e)} className="flex gap-1.5">
            <input
              value={claimText}
              onChange={(e) => setClaimText(e.target.value)}
              placeholder="Record completion claim…"
              className={FIELD_INPUT}
            />
            <button
              type="submit"
              disabled={busy || !claimText.trim()}
              className="shrink-0 rounded border border-line px-2 py-1 text-[10px] text-fg-muted hover:border-accent hover:text-fg disabled:opacity-40"
            >
              Record claim
            </button>
          </form>
        </div>
      </div>

      {/* Dependencies */}
      <div className="border-t border-line-muted pt-3">
        <SectionHeading title="Dependencies" />
        {!team ? (
          <p className="text-[11px] text-fg-subtle">
            Task dependency DAGs are coordinated in team mode.
          </p>
        ) : (
          <>
            {dependsOn.length === 0 ? (
              <p className="mb-2 text-[11px] text-fg-subtle">No upstream dependencies.</p>
            ) : (
              <ul className="mb-2 flex flex-col gap-1">
                {dependsOn.map((depId) => {
                  const target = tasks.find((t) => t.task_id === depId);
                  return (
                    <li
                      key={depId}
                      className="flex items-center gap-1.5 rounded border border-line-muted bg-canvas-inset px-2 py-1 text-[11px]"
                    >
                      <button
                        type="button"
                        onClick={() => selectTask(depId)}
                        className="truncate text-left text-accent hover:underline"
                      >
                        {target
                          ? `${target.number !== null ? `#${target.number} ` : ''}${target.title}`
                          : shortId(depId)}
                      </button>
                      {target && (
                        <span className="ml-auto shrink-0 text-[9px] uppercase text-fg-subtle">
                          {target.state}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRemoveDep(depId)}
                        className="shrink-0 rounded px-1 text-[10px] text-fg-subtle hover:text-danger"
                        title="Remove dependency"
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {availableDeps.length > 0 && (
              <div className="flex gap-1.5">
                <select
                  value={newDepId}
                  onChange={(e) => setNewDepId(e.target.value)}
                  className={FIELD_INPUT}
                >
                  <option value="">Add dependency…</option>
                  {availableDeps.map((t) => (
                    <option key={t.task_id} value={t.task_id}>
                      {t.number !== null ? `#${t.number} ` : ''}
                      {t.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busy || !newDepId}
                  onClick={() => void handleAddDep()}
                  className="shrink-0 rounded border border-line px-2 py-1 text-[10px] text-fg-muted hover:border-accent hover:text-fg disabled:opacity-40"
                >
                  Add
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Deterministic Handoff Bundle */}
      <div className="border-t border-line-muted pt-3">
        <SectionHeading
          title="Handoff bundle"
          badge={
            !team ? (
              <button
                type="button"
                disabled={handoffBusy}
                onClick={() => void handleLoadHandoff(false)}
                className="ml-auto rounded border border-line px-2 py-0.5 text-[10px] text-fg-muted hover:border-accent hover:text-fg disabled:opacity-40"
              >
                {handoffBusy ? 'Loading…' : handoff ? 'Refresh handoff' : 'Load handoff'}
              </button>
            ) : undefined
          }
        />
        {team ? (
          <p className="text-[11px] text-fg-subtle">
            Handoff bundles are generated by the local daemon in local mode.
          </p>
        ) : (
          <>
            {handoffError && <div className="mb-2 text-[11px] text-danger">{handoffError}</div>}
            {handoff && (
              <div className="flex flex-col gap-2 rounded border border-line-muted bg-canvas-inset p-2.5">
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-fg-subtle">
                  <span className="font-mono text-fg-muted" title={handoff.bundle.digest}>
                    digest:{handoff.bundle.digest.slice(0, 12)}
                  </span>
                  <span>·</span>
                  <span>task:{handoff.bundle.coverage.task}</span>
                  <span>·</span>
                  <span>changes:{handoff.bundle.coverage.changes}</span>
                </div>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-fg-muted">
                  {handoff.text}
                </pre>
                {config?.recap.enabled ? (
                  <button
                    type="button"
                    disabled={handoffBusy}
                    onClick={() => void handleLoadHandoff(true)}
                    className="self-start rounded border border-line px-2 py-0.5 text-[10px] text-fg-muted hover:border-accent hover:text-fg disabled:opacity-40"
                  >
                    Generate external recap
                  </button>
                ) : (
                  <div className="text-[10px] text-fg-subtle">
                    Optional external recap is disabled in daemon config.
                  </div>
                )}
                {handoff.recap && (
                  <div className="rounded border border-line bg-canvas p-2 text-[11px]">
                    <div className="mb-1 text-[9px] uppercase tracking-wide text-fg-subtle">
                      External recap (non-authoritative) · {handoff.recap.status}
                    </div>
                    <p className="text-fg-muted">{handoff.recap.text}</p>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Task Comments */}
      <div className="border-t border-line-muted pt-3">
        <SectionHeading title={`Comments (${comments.length})`} />
        {comments.length > 0 && (
          <ul className="mb-2 flex flex-col gap-1.5">
            {comments.map((c) => (
              <li
                key={c.id}
                className="rounded border border-line-muted bg-canvas-inset px-2.5 py-2 text-[11px]"
              >
                <div className="mb-1 flex items-center gap-2 text-[10px] text-fg-subtle">
                  <span className="font-medium text-fg-muted">{authorName(c.author)}</span>
                  <span className="ml-auto">{formatRelative(c.ts)}</span>
                </div>
                <p className="whitespace-pre-wrap text-fg">{c.body}</p>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={(e) => void handleAddComment(e)} className="flex flex-col gap-1.5">
          <textarea
            rows={2}
            value={commentBody}
            onChange={(e) => setCommentBody(e.target.value)}
            placeholder="Write a task comment…"
            className={FIELD_INPUT}
          />
          <button
            type="submit"
            disabled={commentBusy || !commentBody.trim()}
            className="self-end rounded bg-accent-emphasis px-2.5 py-1 text-[11px] font-medium text-white hover:bg-accent disabled:opacity-40"
          >
            {commentBusy ? 'Posting…' : 'Comment'}
          </button>
        </form>
      </div>
    </div>
  );
}

function SessionDetail() {
  const selectedSessionId = useStore((s) => s.selectedSessionId);
  const sessions = useStore((s) => s.sessions);
  const directory = useStore((s) => s.directory);
  const session = sessions.find((s) => s.session_id === selectedSessionId);
  if (!session) return null;
  const developerName = session.developer_id
    ? directory.find((d) => d.userId === session.developer_id)?.displayName
    : undefined;

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <div className="text-[10px] uppercase tracking-wide text-fg-subtle">Session</div>
        <h3 className="text-[14px] font-semibold text-fg">{session.provider_id ?? 'agent'}</h3>
        <div className="mt-0.5 font-mono text-[11px] text-fg-subtle" title={session.session_id}>
          {shortId(session.session_id)}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3">
        <Field label="Status">
          <span className="rounded bg-canvas-inset px-1.5 py-0.5 text-[10px] uppercase">
            {session.status}
          </span>
        </Field>
        <Field label="Fidelity">{session.fidelity}</Field>
        {session.model && <Field label="Model">{session.model}</Field>}
        {session.developer_id && (
          <Field label="Developer">{developerName ?? shortId(session.developer_id)}</Field>
        )}
        <Field label="Started">{formatClock(session.started_at)}</Field>
        {session.ended_at && <Field label="Ended">{formatClock(session.ended_at)}</Field>}
      </dl>
      {session.prompt_summary && (
        <Field label="Prompt summary">
          <span className="text-fg-muted">{session.prompt_summary}</span>
        </Field>
      )}
      {session.cwd && (
        <Field label="Working directory">
          <span className="break-all font-mono text-[11px] text-fg-muted">{session.cwd}</span>
        </Field>
      )}
      <Field label="Provider session">
        <span className="break-all font-mono text-[11px] text-fg-muted">
          {session.provider_session_id}
        </span>
      </Field>
    </div>
  );
}

const TRIAGE_LABEL: Record<NotificationState, string> = {
  inbox: 'Move to inbox',
  saved: 'Save for later',
  done: 'Mark done',
};
const TRIAGE_ORDER: NotificationState[] = ['inbox', 'saved', 'done'];

function NotificationDetail({ notification }: { notification: Notification }) {
  const triageNotification = useStore((s) => s.triageNotification);
  const selectTask = useStore((s) => s.selectTask);
  const selectSession = useStore((s) => s.selectSession);
  const setFilter = useStore((s) => s.setFilter);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const color = notificationKindColor(notification.kind);

  const triage = async (state: NotificationState) => {
    setBusy(true);
    setError(null);
    try {
      await triageNotification(notification.id, state);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const subject = notification.subject_id;
  const openSubject = () => {
    if (!subject) return;
    if (notification.subject_type === 'task') selectTask(subject);
    else if (notification.subject_type === 'session') selectSession(subject);
    else if (notification.subject_type === 'repo') setFilter({ repo: subject });
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <span
          className="mb-2 inline-block rounded px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide"
          style={{ color, backgroundColor: '#ffffff0d' }}
        >
          {notificationKindLabel(notification.kind)}
        </span>
        <h3 className="text-[14px] font-semibold leading-snug text-fg">{notification.title}</h3>
        <div className="mt-1 font-mono text-[11px] text-fg-subtle">
          {new Date(notification.created_at).toLocaleString()} ·{' '}
          {formatClock(notification.created_at)}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3">
        <Field label="State">
          <span className="rounded bg-canvas-inset px-1.5 py-0.5 text-[10px] uppercase tracking-wide">
            {notification.state}
          </span>
        </Field>
        <Field label="Notification ID">
          <span className="font-mono text-[11px] text-fg-muted" title={notification.id}>
            {shortId(notification.id)}
          </span>
        </Field>
        {notification.subject_type && subject && (
          <Field label={notification.subject_type}>
            <IdLink id={subject} onClick={openSubject} />
          </Field>
        )}
      </dl>

      {notification.body && (
        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wide text-fg-subtle">Detail</div>
          <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-fg-muted">
            {notification.body}
          </p>
        </div>
      )}

      <div>
        <div className="mb-1.5 text-[10px] uppercase tracking-wide text-fg-subtle">Triage</div>
        <div className="flex flex-wrap gap-1.5">
          {TRIAGE_ORDER.filter((s) => s !== notification.state).map((state) => (
            <button
              key={state}
              type="button"
              disabled={busy}
              onClick={() => void triage(state)}
              className="rounded-md border border-line bg-canvas-subtle px-2.5 py-1 text-[11px] text-fg hover:border-accent hover:text-accent disabled:opacity-40"
            >
              {TRIAGE_LABEL[state]}
            </button>
          ))}
        </div>
        {error && <div className="mt-2 text-[11px] text-danger">{error}</div>}
      </div>
    </div>
  );
}

export function Inspector() {
  const events = useStore((s) => s.events);
  const selectedEventId = useStore((s) => s.selectedEventId);
  const selectedTaskId = useStore((s) => s.selectedTaskId);
  const selectedSessionId = useStore((s) => s.selectedSessionId);
  const selectedNotificationId = useStore((s) => s.selectedNotificationId);
  const tasks = useStore((s) => s.tasks);
  const notifications = useStore((s) => s.notifications);
  const selectEvent = useStore((s) => s.selectEvent);
  const selectTask = useStore((s) => s.selectTask);
  const selectSession = useStore((s) => s.selectSession);
  const selectNotification = useStore((s) => s.selectNotification);

  const event = selectedEventId ? events.find((e) => e.event_id === selectedEventId) : undefined;
  const task = selectedTaskId ? tasks.find((t) => t.task_id === selectedTaskId) : undefined;
  const notification = selectedNotificationId
    ? notifications.find((n) => n.id === selectedNotificationId)
    : undefined;

  const close = () => {
    selectEvent(null);
    selectTask(null);
    selectSession(null);
    selectNotification(null);
  };

  const title = event
    ? 'Event'
    : task
      ? 'Task'
      : notification
        ? 'Notification'
        : selectedSessionId
          ? 'Session'
          : 'Inspector';
  const hasSelection = Boolean(event || task || notification || selectedSessionId);

  return (
    <aside className="flex w-[360px] shrink-0 flex-col border-l border-line bg-canvas">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{title}</h2>
        {hasSelection && (
          <button
            type="button"
            aria-label="Close inspector"
            onClick={close}
            className="ml-auto flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-canvas-subtle hover:text-fg"
          >
            <CloseIcon size={13} />
          </button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {event ? (
          <EventDetail event={event} />
        ) : task ? (
          <TaskDetail key={task.task_id} task={task} />
        ) : notification ? (
          <NotificationDetail notification={notification} />
        ) : selectedSessionId ? (
          <SessionDetail />
        ) : (
          <div className="flex h-full items-center justify-center px-6 text-center text-[11px] leading-relaxed text-fg-subtle">
            Select an event, task, session or notification to inspect its details.
          </div>
        )}
      </div>
    </aside>
  );
}
