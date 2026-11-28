import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import { teamClient } from '../api/team.js';
import { useStore } from '../store/useStore.js';
import { formatClock, shortId } from '../lib/format.js';
import type {
  ExecutorLease,
  HealthBaseline,
  MergeQueueEntry,
  RankedSuspect,
  Regression,
  Repo,
  RevertTestResult,
  Task,
  WeftEvent,
  Worktree,
} from '../lib/types.js';
import { RefreshIcon } from './icons.js';

export type { ExecutorLease, MergeQueueEntry, RankedSuspect, Regression } from '../lib/types.js';

/** Returns label and Primer color classes for a merge queue entry state. */
export function mergeStateMeta(state: string): { label: string; className: string } {
  switch (state) {
    case 'queued':
      return { label: 'Queued', className: 'border-accent/40 bg-accent/10 text-accent' };
    case 'testing':
      return { label: 'Testing', className: 'border-attention/40 bg-attention/10 text-attention' };
    case 'merged':
      return { label: 'Merged', className: 'border-success/40 bg-success/10 text-success' };
    case 'ejected':
      return { label: 'Ejected', className: 'border-danger/40 bg-danger/10 text-danger' };
    default:
      return { label: state, className: 'border-line bg-canvas-inset text-fg-muted' };
  }
}

/** Checks whether an executor lease is currently held and unexpired. */
export function isLeaseActive(lease: ExecutorLease | null, nowMs = Date.now()): boolean {
  if (!lease || lease.state !== 'held' || !lease.holder_device_id) return false;
  const expiryIso = lease.grace_until ?? lease.expires_at;
  if (!expiryIso) return true;
  const expiryMs = Date.parse(expiryIso);
  return Number.isNaN(expiryMs) || nowMs < expiryMs;
}

/** Sorts suspect commits by descending attribution score, then ascending rank/oid. */
export function sortSuspectsByScore(suspects: readonly RankedSuspect[]): RankedSuspect[] {
  return [...suspects].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.oid.localeCompare(b.oid);
  });
}

/** Formats matched failing-check path overlap for a ranked suspect commit. */
export function formatAttributionOverlap(suspect: RankedSuspect): string {
  if (suspect.overlap <= 0 || suspect.matched_paths.length === 0) {
    return 'No direct failing-check path overlap (recency candidate)';
  }
  return `${suspect.overlap} matched path(s): ${suspect.matched_paths.join(', ')}`;
}

/** Collects deduplicated known repo IDs across local repos, tasks, queue, health, and events. */
export function collectKnownRepoIds(sources: {
  repos: readonly Repo[];
  tasks: readonly Task[];
  entries: readonly MergeQueueEntry[];
  baselines: readonly HealthBaseline[];
  regressions: readonly Regression[];
  events: readonly WeftEvent[];
}): string[] {
  const ids = new Set<string>();
  for (const r of sources.repos) ids.add(r.repo_id);
  for (const t of sources.tasks) if (t.repo_id) ids.add(t.repo_id);
  for (const e of sources.entries) ids.add(e.repo_id);
  for (const b of sources.baselines) ids.add(b.repo_id);
  for (const reg of sources.regressions) ids.add(reg.repo_id);
  for (const ev of sources.events) if (ev.repo_id) ids.add(ev.repo_id);
  return [...ids].sort();
}

/**
 * Merge Queue and Repo Health / Failure Attribution workspace:
 * - Merge Queue: entry list, executor lease status, enqueue branch, local `merge/tick`, team `requeue`.
 * - Health & Attribution: latest healthy baseline, open regressions, ranked suspect commits,
 *   "Confirm via revert-test" (`POST /v1/repos/:id/revert-test` + server confirm), and
 *   explicitly confirmed "Safe revert" (`POST /v1/repos/:id/revert`).
 */
export function MergeHealthView() {
  const mode = useStore((s) => s.mode);
  const connection = useStore((s) => s.connection);
  const repos = useStore((s) => s.repos);
  const tasks = useStore((s) => s.tasks);
  const events = useStore((s) => s.events);
  const filterRepoId = useStore((s) => s.filters.repo);

  const [repoId, setRepoId] = useState('');
  const [branch, setBranch] = useState('main');
  const [worktrees, setWorktrees] = useState<Worktree[]>([]);
  const [revertWorktreeId, setRevertWorktreeId] = useState('');
  const [entries, setEntries] = useState<MergeQueueEntry[]>([]);
  const [lease, setLease] = useState<ExecutorLease | null>(null);
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  const [baselines, setBaselines] = useState<HealthBaseline[]>([]);
  const [latestBaseline, setLatestBaseline] = useState<HealthBaseline | null>(null);
  const [regressions, setRegressions] = useState<Regression[]>([]);
  const [selectedRegressionId, setSelectedRegressionId] = useState<string | null>(null);

  const [enqueueTaskId, setEnqueueTaskId] = useState('');
  const [enqueueBranch, setEnqueueBranch] = useState('');
  const [enqueueTarget, setEnqueueTarget] = useState('main');
  const [enqueueBusy, setEnqueueBusy] = useState(false);

  const [attrBaselineOid, setAttrBaselineOid] = useState('');
  const [attrHead, setAttrHead] = useState('HEAD');
  const [attrCheckId, setAttrCheckId] = useState('test');
  const [attrPaths, setAttrPaths] = useState('');
  const [localSuspects, setLocalSuspects] = useState<RankedSuspect[]>([]);
  const [revertTests, setRevertTests] = useState<Record<string, RevertTestResult>>({});
  const [confirmingRevertOid, setConfirmingRevertOid] = useState<string | null>(null);
  const [manualRevertOid, setManualRevertOid] = useState('');
  const [revertStatus, setRevertStatus] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const knownRepos = useMemo(
    () => collectKnownRepoIds({ repos, tasks, entries, baselines, regressions, events }),
    [repos, tasks, entries, baselines, regressions, events],
  );

  useEffect(() => {
    if (filterRepoId && knownRepos.includes(filterRepoId)) {
      setRepoId(filterRepoId);
      return;
    }
    if (!repoId && knownRepos.length > 0) {
      setRepoId(knownRepos[0]!);
    }
  }, [filterRepoId, knownRepos, repoId]);

  useEffect(() => {
    const repo = repos.find((r) => r.repo_id === repoId);
    if (repo?.default_branch) {
      setBranch(repo.default_branch);
      setEnqueueTarget(repo.default_branch);
    }
  }, [repos, repoId]);

  useEffect(() => {
    if (!repoId || mode !== 'local') {
      setWorktrees([]);
      return;
    }
    let cancelled = false;
    void api
      .worktrees(repoId)
      .then((data) => {
        if (!cancelled) setWorktrees(data.worktrees ?? []);
      })
      .catch(() => {
        if (!cancelled) setWorktrees([]);
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, mode]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    setQueueNotice(null);
    try {
      if (mode === 'team' && connection) {
        const team = teamClient(connection);
        const [entData, baseData, regData, latestData, leaseData] = await Promise.all([
          team.mergeEntries({ ...(repoId ? { repoId } : {}), limit: 200 }),
          team.healthBaselines({ ...(repoId ? { repoId } : {}), limit: 50 }),
          team.healthRegressions({ ...(repoId ? { repoId } : {}), limit: 100 }),
          repoId && branch.trim()
            ? team.latestBaseline(repoId, branch.trim()).catch(() => ({ baseline: null }))
            : Promise.resolve({ baseline: null }),
          repoId
            ? team.mergeLease(repoId).catch(() => ({ lease: null }))
            : Promise.resolve({ lease: null }),
        ]);
        setEntries(entData.entries ?? []);
        setBaselines(baseData.baselines ?? []);
        setRegressions(regData.regressions ?? []);
        setSelectedRegressionId((prev) =>
          prev && (regData.regressions ?? []).some((r) => r.id === prev)
            ? prev
            : (regData.regressions?.[0]?.id ?? null),
        );
        setLatestBaseline(latestData.baseline ?? null);
        setLease(leaseData.lease ?? null);
      } else if (repoId) {
        try {
          const data = await api.mergeEntries(repoId);
          setEntries(data.entries ?? []);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes('409') || msg.includes('solo_mode')) {
            setEntries([]);
            setQueueNotice(
              'Local merge queue executor requires daemon team mode; attribution and safe revert remain available locally.',
            );
          } else {
            throw err;
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [mode, connection, repoId, branch]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const selectedRegression = useMemo(
    () => regressions.find((r) => r.id === selectedRegressionId) ?? null,
    [regressions, selectedRegressionId],
  );

  const displayedSuspects = useMemo(() => {
    const raw = mode === 'team' ? (selectedRegression?.suspected_changes ?? []) : localSuspects;
    return sortSuspectsByScore(raw);
  }, [mode, selectedRegression, localSuspects]);

  const handleEnqueue = async () => {
    if (!repoId || !enqueueTaskId.trim() || !enqueueBranch.trim()) return;
    setEnqueueBusy(true);
    setError(null);
    try {
      if (mode === 'team' && connection) {
        await teamClient(connection).enqueueMerge({
          repo_id: repoId,
          task_id: enqueueTaskId.trim(),
          branch: enqueueBranch.trim(),
          target_branch: enqueueTarget.trim() || 'main',
        });
      } else {
        await api.enqueueMerge(repoId, {
          task_id: enqueueTaskId.trim(),
          branch: enqueueBranch.trim(),
          target_branch: enqueueTarget.trim() || 'main',
        });
      }
      setEnqueueBranch('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setEnqueueBusy(false);
    }
  };

  const handleTick = async () => {
    if (!repoId || mode !== 'local') return;
    setBusyAction('tick');
    setError(null);
    setQueueNotice(null);
    try {
      const outcome = await api.tickMerge(repoId);
      setQueueNotice(
        outcome.status === 'merged'
          ? `Merged ${shortId(outcome.entryId)} at ${shortId(outcome.mergedOid)}`
          : outcome.status === 'ejected'
            ? `Ejected ${shortId(outcome.entryId)}: ${outcome.reason}`
            : `Executor tick: ${outcome.status}`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRequeue = async (entryId: string) => {
    if (!connection) return;
    setBusyAction(entryId);
    setError(null);
    try {
      await teamClient(connection).requeueMerge(entryId);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const runLocalAttribution = async () => {
    if (!repoId || !attrBaselineOid.trim()) return;
    setBusyAction('attribute');
    setError(null);
    try {
      const paths = attrPaths
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const data = await api.attribute(repoId, {
        baseline_oid: attrBaselineOid.trim(),
        ...(attrHead.trim() ? { head: attrHead.trim() } : {}),
        failing_checks: [{ check_id: attrCheckId.trim() || 'test', paths }],
      });
      setLocalSuspects(data.suspects ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const runRevertTest = async (suspectOid: string) => {
    if (!repoId) return;
    setBusyAction(`revert-test:${suspectOid}`);
    setError(null);
    try {
      const result = await api.revertTest(repoId, {
        suspect_oid: suspectOid,
        ...(attrHead.trim() ? { head: attrHead.trim() } : {}),
      });
      setRevertTests((prev) => ({ ...prev, [suspectOid]: result }));
      if (result.confirmed && selectedRegression && connection) {
        await teamClient(connection).confirmRegression(selectedRegression.id, {
          confirmed_change_id: suspectOid,
          revert_oid: result.revertOid,
        });
        await loadData();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const confirmServerSuspect = async (suspectOid: string, revertOid?: string | undefined) => {
    if (!connection || !selectedRegression) return;
    setBusyAction(`confirm:${suspectOid}`);
    setError(null);
    try {
      await teamClient(connection).confirmRegression(selectedRegression.id, {
        confirmed_change_id: suspectOid,
        ...(revertOid ? { revert_oid: revertOid } : {}),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const executeSafeRevert = async (commitOid: string) => {
    if (!repoId || !commitOid.trim()) return;
    setBusyAction(`revert:${commitOid}`);
    setError(null);
    setRevertStatus(null);
    try {
      const data = await api.revertCommit(repoId, {
        commitOid: commitOid.trim(),
        ...(revertWorktreeId ? { worktreeId: revertWorktreeId } : {}),
      });
      if (!data.ok) {
        const conflicts = data.conflicted_paths?.length
          ? ` (${data.conflicted_paths.join(', ')})`
          : '';
        throw new Error(`${data.message ?? 'Safe revert aborted on conflict'}${conflicts}`);
      }
      setConfirmingRevertOid(null);
      setManualRevertOid('');
      setRevertStatus(
        `Reverted ${shortId(commitOid)} cleanly${data.revert_oid ? ` → ${shortId(data.revert_oid)}` : ''}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const leaseActive = isLeaseActive(lease);

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-canvas">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <h1 className="text-sm font-semibold text-fg">Merge Queue &amp; Repo Health</h1>
        {knownRepos.length > 0 ? (
          <select
            aria-label="Repository"
            value={repoId}
            onChange={(e) => {
              setRepoId(e.target.value);
              setRevertWorktreeId('');
            }}
            className="rounded border border-line bg-canvas-inset px-2 py-1 text-xs text-fg outline-none"
          >
            {knownRepos.map((id) => {
              const r = repos.find((x) => x.repo_id === id);
              return (
                <option key={id} value={id}>
                  {r ? r.name : id}
                </option>
              );
            })}
          </select>
        ) : (
          <input
            aria-label="Repository ID"
            value={repoId}
            onChange={(e) => setRepoId(e.target.value)}
            placeholder="repo_id…"
            className="w-40 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-xs text-fg outline-none"
          />
        )}
        <input
          aria-label="Target branch"
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
          placeholder="main"
          className="w-28 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
        />
        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          aria-label="Refresh merge and health"
          className="ml-auto flex h-7 w-7 items-center justify-center rounded border border-line text-fg-muted hover:text-fg disabled:opacity-40"
        >
          <RefreshIcon size={13} />
        </button>
      </header>

      {error && (
        <div
          role="alert"
          className="mx-4 mt-3 rounded border border-danger/40 bg-danger/10 p-2 text-xs text-danger"
        >
          {error}
        </div>
      )}
      {queueNotice && (
        <div
          role="status"
          className="mx-4 mt-3 rounded border border-accent/30 bg-accent/10 p-2 text-xs text-fg"
        >
          {queueNotice}
        </div>
      )}
      {revertStatus && (
        <div
          role="status"
          className="mx-4 mt-3 rounded border border-success/40 bg-success/10 p-2 text-xs text-success"
        >
          {revertStatus}
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        <section className="space-y-3 rounded border border-line bg-canvas-subtle/20 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
              Merge Queue
            </h2>
            {mode === 'team' && (
              <span
                className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                  leaseActive
                    ? 'border-success/40 bg-success/10 text-success'
                    : 'border-line bg-canvas-inset text-fg-subtle'
                }`}
              >
                Executor lease:{' '}
                {leaseActive && lease
                  ? `held by ${shortId(lease.holder_device_id)} (epoch ${lease.lease_epoch})`
                  : 'idle'}
              </span>
            )}
            {mode === 'local' && (
              <button
                type="button"
                disabled={busyAction === 'tick' || !repoId}
                onClick={() => void handleTick()}
                className="ml-auto rounded border border-accent/50 px-2.5 py-1 text-xs text-accent hover:bg-accent/10 disabled:opacity-40"
              >
                {busyAction === 'tick' ? 'Running tick…' : 'Run merge/tick'}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Enqueue task"
              value={enqueueTaskId}
              onChange={(e) => {
                const id = e.target.value;
                setEnqueueTaskId(id);
                const t = tasks.find((x) => x.task_id === id);
                if (t?.branch) setEnqueueBranch(t.branch);
              }}
              className="max-w-[180px] rounded border border-line bg-canvas-inset px-2 py-1 text-[11px] text-fg outline-none"
            >
              <option value="">Select task…</option>
              {tasks.map((t) => (
                <option key={t.task_id} value={t.task_id}>
                  {t.title}
                </option>
              ))}
            </select>
            <input
              value={enqueueTaskId}
              onChange={(e) => setEnqueueTaskId(e.target.value)}
              placeholder="task_id"
              aria-label="Task ID"
              className="w-36 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
            />
            <input
              value={enqueueBranch}
              onChange={(e) => setEnqueueBranch(e.target.value)}
              placeholder="task branch"
              aria-label="Branch to enqueue"
              className="w-40 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
            />
            <input
              value={enqueueTarget}
              onChange={(e) => setEnqueueTarget(e.target.value)}
              placeholder="target (main)"
              aria-label="Target branch"
              className="w-28 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
            />
            <button
              type="button"
              disabled={enqueueBusy || !repoId || !enqueueTaskId.trim() || !enqueueBranch.trim()}
              onClick={() => void handleEnqueue()}
              className="rounded bg-accent-emphasis px-3 py-1 text-xs font-medium text-white hover:bg-accent disabled:opacity-40"
            >
              {enqueueBusy ? 'Enqueuing…' : 'Enqueue branch'}
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-line text-[10px] uppercase text-fg-subtle">
                  <th className="py-1.5 pr-3">#</th>
                  <th className="py-1.5 pr-3">State</th>
                  <th className="py-1.5 pr-3">Task</th>
                  <th className="py-1.5 pr-3">Branch</th>
                  <th className="py-1.5 pr-3">Evidence / OID</th>
                  <th className="py-1.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {entries.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-4 text-center text-fg-subtle">
                      No merge queue entries for this scope.
                    </td>
                  </tr>
                ) : (
                  entries.map((e) => {
                    const meta = mergeStateMeta(e.state);
                    return (
                      <tr key={e.id} className="border-b border-line-muted">
                        <td className="py-2 pr-3 font-mono text-fg-subtle">{e.position}</td>
                        <td className="py-2 pr-3">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] uppercase ${meta.className}`}
                          >
                            {meta.label}
                          </span>
                        </td>
                        <td className="py-2 pr-3 font-mono">{shortId(e.task_id)}</td>
                        <td className="py-2 pr-3 font-mono text-fg">
                          {e.branch ?? '—'} → {e.target_branch}
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-fg-muted">
                          {e.ejected_reason ? (
                            <span className="text-danger">{e.ejected_reason}</span>
                          ) : e.merged_oid ? (
                            <span>merged {shortId(e.merged_oid)}</span>
                          ) : e.validation_run_id ? (
                            <span>val {shortId(e.validation_run_id)}</span>
                          ) : (
                            <span>attempts: {e.attempts}</span>
                          )}
                        </td>
                        <td className="py-2 text-right">
                          {mode === 'team' && e.state === 'ejected' && (
                            <button
                              type="button"
                              disabled={busyAction === e.id}
                              onClick={() => void handleRequeue(e.id)}
                              className="rounded border border-line px-2 py-0.5 text-[11px] text-fg hover:border-accent disabled:opacity-40"
                            >
                              Requeue
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="space-y-4 rounded border border-line bg-canvas-subtle/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
              Health &amp; Failure Attribution
            </h2>
            {latestBaseline ? (
              <div className="rounded border border-success/40 bg-success/10 px-2.5 py-1 font-mono text-[11px] text-success">
                Healthy baseline ({latestBaseline.branch}): {shortId(latestBaseline.commit_oid)} ·{' '}
                {formatClock(latestBaseline.established_at)}
              </div>
            ) : (
              <span className="text-[11px] text-fg-subtle">
                {mode === 'team'
                  ? 'No healthy baseline recorded for this branch'
                  : 'Local attribution sweep'}
              </span>
            )}
          </div>

          {mode === 'team' && (
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="rounded border border-line bg-canvas p-3">
                <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
                  Regressions ({regressions.length})
                </div>
                {regressions.length === 0 ? (
                  <p className="mt-2 text-xs text-fg-subtle">No regressions recorded.</p>
                ) : (
                  <ul className="mt-2 space-y-1.5">
                    {regressions.map((reg) => {
                      const active = reg.id === selectedRegression?.id;
                      return (
                        <li key={reg.id}>
                          <button
                            type="button"
                            onClick={() => setSelectedRegressionId(reg.id)}
                            className={`flex w-full items-center gap-2 rounded border px-2.5 py-1.5 text-left text-xs ${
                              active
                                ? 'border-accent bg-accent/10'
                                : 'border-line-muted bg-canvas-inset hover:border-line'
                            }`}
                          >
                            <span
                              className={`rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase ${
                                reg.state === 'confirmed'
                                  ? 'bg-success/15 text-success'
                                  : 'bg-danger/15 text-danger'
                              }`}
                            >
                              {reg.state}
                            </span>
                            <span className="truncate font-mono text-[11px] text-fg">
                              {reg.failing_checks?.map((c) => c.check_id).join(', ') ||
                                reg.failure_fingerprint}
                            </span>
                            <span className="ml-auto font-mono text-[10px] text-fg-subtle">
                              {formatClock(reg.first_seen)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="rounded border border-line bg-canvas p-3">
                <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
                  Recent baselines ({baselines.length})
                </div>
                {baselines.length === 0 ? (
                  <p className="mt-2 text-xs text-fg-subtle">No baselines established yet.</p>
                ) : (
                  <ul className="mt-2 space-y-1 font-mono text-[11px] text-fg-muted">
                    {baselines.slice(0, 6).map((b) => (
                      <li key={b.id} className="flex items-center gap-2">
                        <span className="text-success">{b.branch}</span>
                        <span>{shortId(b.commit_oid)}</span>
                        <span className="ml-auto text-[10px] text-fg-subtle">
                          {formatClock(b.established_at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {mode === 'local' && (
            <div className="rounded border border-line bg-canvas p-3">
              <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
                Score suspect commits since baseline
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  value={attrBaselineOid}
                  onChange={(e) => setAttrBaselineOid(e.target.value)}
                  placeholder="baseline_oid / ref"
                  aria-label="Baseline OID"
                  className="w-40 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
                />
                <input
                  value={attrHead}
                  onChange={(e) => setAttrHead(e.target.value)}
                  placeholder="HEAD"
                  aria-label="Head ref"
                  className="w-28 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
                />
                <input
                  value={attrCheckId}
                  onChange={(e) => setAttrCheckId(e.target.value)}
                  placeholder="failing check_id"
                  aria-label="Failing check ID"
                  className="w-32 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
                />
                <input
                  value={attrPaths}
                  onChange={(e) => setAttrPaths(e.target.value)}
                  placeholder="implicated paths (comma-separated)"
                  aria-label="Implicated paths"
                  className="min-w-[200px] flex-1 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
                />
                <button
                  type="button"
                  disabled={busyAction === 'attribute' || !repoId || !attrBaselineOid.trim()}
                  onClick={() => void runLocalAttribution()}
                  className="rounded bg-accent-emphasis px-3 py-1 text-xs font-medium text-white hover:bg-accent disabled:opacity-40"
                >
                  {busyAction === 'attribute' ? 'Scoring…' : 'Attribute suspects'}
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
              Suspect commits ranked by attribution score ({displayedSuspects.length})
            </div>
            {displayedSuspects.length === 0 ? (
              <div className="rounded border border-line-muted bg-canvas p-3 text-xs text-fg-subtle">
                {mode === 'team'
                  ? 'Select a regression with attributed suspects.'
                  : 'Run an attribution sweep above to rank candidate culprit commits.'}
              </div>
            ) : (
              displayedSuspects.map((s) => {
                const rt = revertTests[s.oid];
                const confirmingThis = confirmingRevertOid === s.oid;
                return (
                  <div key={s.oid} className="rounded border border-line bg-canvas p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-canvas-subtle px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent">
                        #{s.rank} · score {s.score.toLocaleString()}
                      </span>
                      <span className="font-mono text-fg">{shortId(s.oid)}</span>
                      <span className="font-medium text-fg">{s.subject}</span>
                      <span className="ml-auto text-[11px] text-fg-subtle">{s.author_name}</span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-fg-muted">
                      {formatAttributionOverlap(s)}
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {mode === 'local' ? (
                        <>
                          <button
                            type="button"
                            disabled={busyAction === `revert-test:${s.oid}`}
                            onClick={() => void runRevertTest(s.oid)}
                            className="rounded border border-accent/50 px-2.5 py-1 text-[11px] text-accent hover:bg-accent/10 disabled:opacity-40"
                          >
                            {busyAction === `revert-test:${s.oid}`
                              ? 'Testing revert…'
                              : 'Confirm via revert-test'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingRevertOid(confirmingThis ? null : s.oid)}
                            className="rounded border border-danger/40 px-2.5 py-1 text-[11px] text-danger hover:bg-danger/10"
                          >
                            Safe revert…
                          </button>
                        </>
                      ) : (
                        selectedRegression &&
                        selectedRegression.state === 'open' && (
                          <button
                            type="button"
                            disabled={busyAction === `confirm:${s.oid}`}
                            onClick={() =>
                              void confirmServerSuspect(
                                s.oid,
                                rt?.confirmed ? rt.revertOid : undefined,
                              )
                            }
                            className="rounded border border-accent/50 px-2.5 py-1 text-[11px] text-accent hover:bg-accent/10 disabled:opacity-40"
                          >
                            Confirm culprit on server
                          </button>
                        )
                      )}
                    </div>

                    {rt && (
                      <div
                        className={`mt-2 rounded border p-2 font-mono text-[11px] ${
                          rt.confirmed
                            ? 'border-success/40 bg-success/10 text-success'
                            : 'border-danger/40 bg-danger/10 text-danger'
                        }`}
                      >
                        {rt.confirmed
                          ? `Confirmed via revert-test: revert OID ${shortId(rt.revertOid)} passed validation run ${shortId(rt.runId)} (${rt.revertedPaths.length} path(s))`
                          : `Revert-test failed (${rt.reason})${rt.conflictedPaths?.length ? `: ${rt.conflictedPaths.join(', ')}` : ''}`}
                      </div>
                    )}

                    {confirmingThis && mode === 'local' && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 rounded border border-danger/40 bg-danger/5 p-2.5">
                        <span className="text-[11px] text-fg-muted">
                          Snapshots auto-WIP first and runs{' '}
                          <code className="font-mono">git revert --no-edit</code> on{' '}
                          <code className="font-mono text-fg">{shortId(s.oid)}</code> (aborts
                          cleanly on conflict).
                        </span>
                        <button
                          type="button"
                          disabled={busyAction === `revert:${s.oid}`}
                          onClick={() => void executeSafeRevert(s.oid)}
                          className="ml-auto rounded bg-danger px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-40"
                        >
                          {busyAction === `revert:${s.oid}` ? 'Reverting…' : 'Confirm safe revert'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingRevertOid(null)}
                          className="rounded px-2 py-1 text-[11px] text-fg-muted hover:text-fg"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {mode === 'local' && (
            <div className="rounded border border-line bg-canvas p-3">
              <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
                Safe revert by commit OID
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  value={manualRevertOid}
                  onChange={(e) => setManualRevertOid(e.target.value)}
                  placeholder="Commit OID to revert safely…"
                  aria-label="Manual revert commit OID"
                  className="w-64 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
                />
                {worktrees.length > 0 && (
                  <select
                    aria-label="Revert worktree"
                    value={revertWorktreeId}
                    onChange={(e) => setRevertWorktreeId(e.target.value)}
                    className="max-w-[180px] rounded border border-line bg-canvas-inset px-2 py-1 text-[11px] text-fg outline-none"
                  >
                    <option value="">Main worktree</option>
                    {worktrees.map((w) => (
                      <option key={w.worktree_id} value={w.worktree_id}>
                        {w.branch}
                      </option>
                    ))}
                  </select>
                )}
                {confirmingRevertOid === '__manual__' ? (
                  <>
                    <button
                      type="button"
                      disabled={busyAction === `revert:${manualRevertOid}`}
                      onClick={() => void executeSafeRevert(manualRevertOid)}
                      className="rounded bg-danger px-3 py-1 text-xs font-semibold text-white disabled:opacity-40"
                    >
                      Confirm safe revert
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingRevertOid(null)}
                      className="rounded px-2 py-1 text-xs text-fg-muted hover:text-fg"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={!repoId || !manualRevertOid.trim()}
                    onClick={() => setConfirmingRevertOid('__manual__')}
                    className="rounded border border-danger/40 px-3 py-1 text-xs text-danger hover:bg-danger/10 disabled:opacity-40"
                  >
                    Safe revert…
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
