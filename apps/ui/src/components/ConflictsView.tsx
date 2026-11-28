import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import { teamClient } from '../api/team.js';
import { useStore } from '../store/useStore.js';
import { formatClock, formatRelative, shortId } from '../lib/format.js';
import {
  actorLabel,
  type ConflictCard,
  type ConflictDetectionResult,
  type ConflictHistoryEvent,
  type ConflictKind,
  type ConflictSeverity,
  type ConflictState,
  type OverlapResult,
  type Task,
  type Worktree,
} from '../lib/types.js';
import { RefreshIcon } from './icons.js';

export type { ConflictCard, ConflictKind, ConflictSeverity, ConflictState } from '../lib/types.js';

export interface ConflictFilterOptions {
  state?: ConflictState | 'all';
  severity?: ConflictSeverity | 'all';
  kind?: ConflictKind | 'all';
  search?: string;
}

const SEVERITY_RANK: Record<ConflictSeverity, number> = { blocking: 3, warning: 2, info: 1 };
const STATE_RANK: Record<ConflictState, number> = { open: 3, resolved: 2, dismissed: 1 };

/** Returns color and label metadata for a conflict severity level. */
export function conflictSeverityMeta(severity: ConflictSeverity): {
  label: string;
  className: string;
} {
  switch (severity) {
    case 'blocking':
      return { label: 'Blocking', className: 'border-danger/40 bg-danger/10 text-danger' };
    case 'warning':
      return { label: 'Warning', className: 'border-attention/40 bg-attention/10 text-attention' };
    case 'info':
      return { label: 'Info', className: 'border-accent/40 bg-accent/10 text-accent' };
  }
}

/** Formats a human label for a conflict kind identifier. */
export function conflictKindLabel(kind: ConflictKind): string {
  switch (kind) {
    case 'textual':
      return 'Textual merge';
    case 'file_overlap':
      return 'File overlap';
    case 'symbol_overlap':
      return 'Symbol overlap';
    case 'signature_impact':
      return 'Signature impact';
    case 'contract':
      return 'Contract gate';
    case 'schema':
      return 'Schema migration';
  }
}

/** Filters conflict cards by state, severity, kind, and free-text query. */
export function filterConflictCards(
  cards: readonly ConflictCard[],
  opts: ConflictFilterOptions,
): ConflictCard[] {
  const q = (opts.search ?? '').trim().toLowerCase();
  return cards.filter((c) => {
    if (opts.state && opts.state !== 'all' && c.state !== opts.state) return false;
    if (opts.severity && opts.severity !== 'all' && c.severity !== opts.severity) return false;
    if (opts.kind && opts.kind !== 'all' && c.kind !== opts.kind) return false;
    if (q) {
      const hay = [
        c.canonical_key,
        c.kind,
        c.branch_a ?? '',
        c.branch_b ?? '',
        ...c.paths,
        ...c.task_ids,
        ...c.symbol_ids,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Sorts conflict cards with open & blocking conflicts first, then most recently seen. */
export function sortConflictCards(cards: readonly ConflictCard[]): ConflictCard[] {
  return [...cards].sort((a, b) => {
    const st = (STATE_RANK[b.state] ?? 0) - (STATE_RANK[a.state] ?? 0);
    if (st !== 0) return st;
    const sv = (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0);
    if (sv !== 0) return sv;
    const ta = Date.parse(a.last_detected_at ?? a.created_at) || 0;
    const tb = Date.parse(b.last_detected_at ?? b.created_at) || 0;
    return tb - ta;
  });
}

/** Summarizes an append-only conflict evidence record for inspector display. */
export function summarizeConflictEvidence(record: Record<string, unknown>): {
  title: string;
  detail: string;
  deviceId: string | null;
  precision: string | null;
} {
  const kind = typeof record.kind === 'string' ? record.kind : 'evidence';
  const deviceId = typeof record.detector_device_id === 'string' ? record.detector_device_id : null;
  const precision = typeof record.precision === 'string' ? record.precision : null;

  if (kind === 'merge-tree') {
    const paths = Array.isArray(record.conflicted_paths) ? record.conflicted_paths.length : 0;
    return {
      title: `merge-tree gate (${String(record.branch ?? '?')} vs ${String(record.base_ref ?? 'base')})`,
      detail: `${paths} conflicted path(s)`,
      deviceId,
      precision,
    };
  }
  if (kind === 'diff-overlap') {
    const paths = Array.isArray(record.paths) ? record.paths.length : 0;
    return {
      title: `file overlap (${String(record.branch_a ?? '?')} ↔ ${String(record.branch_b ?? '?')})`,
      detail: `${paths} shared modified path(s)`,
      deviceId,
      precision,
    };
  }
  if (kind === 'symbol-overlap') {
    const syms = Array.isArray(record.symbols) ? record.symbols.length : 0;
    return {
      title: `symbol overlap (${String(record.branch_a ?? '?')} ↔ ${String(record.branch_b ?? '?')})`,
      detail: `${syms} shared symbol(s)${record.signature_collision ? ' · signature collision' : ''}`,
      deviceId,
      precision,
    };
  }
  if (kind === 'signature-impact') {
    const callers = Array.isArray(record.callers) ? record.callers.length : 0;
    return {
      title: `signature ${String(record.change_kind ?? 'change')}: ${String(record.name ?? '?')}`,
      detail: `${callers} caller site(s) in ${String(record.file_path ?? '')}`,
      deviceId,
      precision,
    };
  }
  return {
    title: kind,
    detail: JSON.stringify(record).slice(0, 140),
    deviceId,
    precision,
  };
}

/** Collects tasks with branches scoped to a repo (or unassigned repo) for local sweeps. */
export function buildTaskBranchCandidates(
  tasks: readonly Task[],
  repoId: string,
  worktrees: readonly Worktree[] = [],
): Array<{ task_id: string; branch: string; title: string }> {
  const seen = new Set<string>();
  const out: Array<{ task_id: string; branch: string; title: string }> = [];
  for (const t of tasks) {
    if (!t.branch || (t.repo_id && t.repo_id !== repoId)) continue;
    const key = `${t.task_id}:${t.branch}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ task_id: t.task_id, branch: t.branch, title: t.title });
  }
  for (const w of worktrees) {
    if (w.repo_id !== repoId) continue;
    const key = `${w.task_id}:${w.branch}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ task_id: w.task_id, branch: w.branch, title: `worktree ${shortId(w.task_id)}` });
  }
  return out;
}

function TeamConflictsPanel() {
  const connection = useStore((s) => s.connection);
  const [cards, setCards] = useState<ConflictCard[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stateFilter, setStateFilter] = useState<ConflictState | 'all'>('open');
  const [severityFilter, setSeverityFilter] = useState<ConflictSeverity | 'all'>('all');
  const [kindFilter, setKindFilter] = useState<ConflictKind | 'all'>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [history, setHistory] = useState<ConflictHistoryEvent[]>([]);
  const [note, setNote] = useState('');
  const [acting, setActing] = useState(false);

  const loadConflicts = useCallback(async () => {
    if (!connection) return;
    setLoading(true);
    setError(null);
    try {
      const data = await teamClient(connection).conflicts({ limit: 500 });
      const list = data.conflicts ?? [];
      setCards(list);
      setSelectedId((prev) =>
        prev && list.some((c) => c.id === prev) ? prev : (list[0]?.id ?? null),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [connection]);

  useEffect(() => {
    void loadConflicts();
  }, [loadConflicts]);

  useEffect(() => {
    if (!connection || !selectedId) {
      setHistory([]);
      return;
    }
    let cancelled = false;
    void teamClient(connection)
      .conflictHistory(selectedId)
      .then((data) => {
        if (!cancelled) setHistory(data.history ?? []);
      })
      .catch(() => {
        if (!cancelled) setHistory([]);
      });
    return () => {
      cancelled = true;
    };
  }, [connection, selectedId]);

  const visible = useMemo(
    () =>
      sortConflictCards(
        filterConflictCards(cards, {
          state: stateFilter,
          severity: severityFilter,
          kind: kindFilter,
          search,
        }),
      ),
    [cards, stateFilter, severityFilter, kindFilter, search],
  );
  const selected = useMemo(
    () =>
      visible.find((c) => c.id === selectedId) ?? cards.find((c) => c.id === selectedId) ?? null,
    [visible, cards, selectedId],
  );

  const decide = async (action: 'resolve' | 'dismiss') => {
    if (!connection || !selected) return;
    setActing(true);
    setError(null);
    try {
      const team = teamClient(connection);
      const trimmedNote = note.trim() ? note.trim() : undefined;
      if (action === 'resolve') await team.resolveConflict(selected.id, trimmedNote);
      else await team.dismissConflict(selected.id, trimmedNote);
      setNote('');
      await loadConflicts();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActing(false);
    }
  };

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-canvas">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <h1 className="text-sm font-semibold text-fg">Conflicts</h1>
        <span className="font-mono text-[11px] text-fg-subtle">
          {visible.length} shown / {cards.length} total
        </span>
        <div className="ml-auto flex items-center gap-2">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search key, path, branch…"
            className="w-44 rounded border border-line bg-canvas-inset px-2 py-1 text-[11px] text-fg outline-none focus:border-accent"
          />
          <select
            aria-label="Filter conflict state"
            value={stateFilter}
            onChange={(e) => setStateFilter(e.target.value as ConflictState | 'all')}
            className="rounded border border-line bg-canvas-inset px-2 py-1 text-[11px] text-fg outline-none"
          >
            <option value="all">All states</option>
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="dismissed">Dismissed</option>
          </select>
          <select
            aria-label="Filter conflict severity"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as ConflictSeverity | 'all')}
            className="rounded border border-line bg-canvas-inset px-2 py-1 text-[11px] text-fg outline-none"
          >
            <option value="all">All severities</option>
            <option value="blocking">Blocking</option>
            <option value="warning">Warning</option>
            <option value="info">Info</option>
          </select>
          <select
            aria-label="Filter conflict kind"
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as ConflictKind | 'all')}
            className="rounded border border-line bg-canvas-inset px-2 py-1 text-[11px] text-fg outline-none"
          >
            <option value="all">All kinds</option>
            <option value="textual">Textual</option>
            <option value="file_overlap">File overlap</option>
            <option value="symbol_overlap">Symbol overlap</option>
            <option value="signature_impact">Signature impact</option>
            <option value="contract">Contract</option>
            <option value="schema">Schema</option>
          </select>
          <button
            type="button"
            onClick={() => void loadConflicts()}
            disabled={loading}
            aria-label="Refresh conflicts"
            className="flex h-7 w-7 items-center justify-center rounded border border-line text-fg-muted hover:text-fg disabled:opacity-40"
          >
            <RefreshIcon size={13} />
          </button>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="m-3 rounded border border-danger/40 bg-danger/10 p-2 text-xs text-danger"
        >
          {error}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="w-[340px] shrink-0 overflow-y-auto border-r border-line">
          {visible.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-fg-subtle">
              {loading ? 'Loading server conflicts…' : 'No conflicts match current filters.'}
            </div>
          ) : (
            <ul>
              {visible.map((c) => {
                const sev = conflictSeverityMeta(c.severity);
                const active = selected?.id === c.id;
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(c.id)}
                      className={`flex w-full flex-col gap-1 border-b border-line-muted px-3 py-2.5 text-left ${
                        active ? 'bg-canvas-subtle' : 'hover:bg-canvas-subtle/60'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[9px] font-medium uppercase ${sev.className}`}
                        >
                          {sev.label}
                        </span>
                        <span className="rounded bg-canvas-inset px-1.5 py-0.5 text-[9px] uppercase text-fg-muted">
                          {conflictKindLabel(c.kind)}
                        </span>
                        <span className="ml-auto font-mono text-[10px] uppercase text-fg-subtle">
                          {c.state}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[11px] text-fg">
                        {c.paths.length > 0 ? c.paths.join(', ') : c.canonical_key}
                      </div>
                      <div className="flex items-center gap-2 text-[10px] text-fg-subtle">
                        <span className="truncate font-mono">
                          {[c.branch_a, c.branch_b].filter(Boolean).join(' ↔ ') ||
                            `${c.task_ids.length} task(s)`}
                        </span>
                        <span className="ml-auto shrink-0">
                          {formatRelative(c.last_detected_at ?? c.created_at)}
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <section className="min-w-0 flex-1 overflow-y-auto p-4">
          {!selected ? (
            <div className="flex h-full items-center justify-center text-xs text-fg-subtle">
              Select a conflict card to inspect its canonical key, affected paths, and evidence
              trail.
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase ${conflictSeverityMeta(selected.severity).className}`}
                    >
                      {selected.severity}
                    </span>
                    <span className="rounded bg-canvas-subtle px-2 py-0.5 text-[10px] uppercase text-fg-muted">
                      {conflictKindLabel(selected.kind)}
                    </span>
                    <span className="rounded bg-canvas-inset px-2 py-0.5 font-mono text-[10px] uppercase text-fg">
                      {selected.state}
                    </span>
                    {selected.reopen_count > 0 && (
                      <span className="text-[10px] text-attention">
                        reopened ×{selected.reopen_count}
                      </span>
                    )}
                  </div>
                  <div
                    className="mt-2 font-mono text-[11px] text-fg-muted"
                    title={selected.canonical_key}
                  >
                    Key: {selected.canonical_key}
                  </div>
                </div>
                <div className="font-mono text-[10px] text-fg-subtle">
                  epoch {selected.detection_epoch} · id {shortId(selected.id)}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded border border-line bg-canvas-subtle/40 p-3">
                  <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
                    Involved tasks
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {selected.task_ids.map((id) => (
                      <span
                        key={id}
                        className="rounded bg-canvas-inset px-1.5 py-0.5 font-mono text-[11px] text-fg"
                      >
                        {id}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="rounded border border-line bg-canvas-subtle/40 p-3">
                  <div className="text-[10px] uppercase tracking-wide text-fg-subtle">Branches</div>
                  <div className="mt-1 font-mono text-[11px] text-fg">
                    {[selected.branch_a, selected.branch_b].filter(Boolean).join(' ↔ ') || '—'}
                  </div>
                </div>
              </div>

              <div className="rounded border border-line bg-canvas-subtle/40 p-3">
                <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
                  Affected paths ({selected.paths.length})
                </div>
                {selected.paths.length === 0 ? (
                  <div className="mt-1 text-xs text-fg-subtle">No paths recorded.</div>
                ) : (
                  <ul className="mt-1.5 space-y-1 font-mono text-[11px] text-fg">
                    {selected.paths.map((p) => (
                      <li key={p} className="truncate">
                        {p}
                      </li>
                    ))}
                  </ul>
                )}
                {selected.symbol_ids.length > 0 && (
                  <div className="mt-3 border-t border-line pt-2">
                    <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
                      Symbols ({selected.symbol_ids.length})
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {selected.symbol_ids.map((sym) => (
                        <span
                          key={sym}
                          className="rounded bg-canvas-inset px-1.5 py-0.5 font-mono text-[10px] text-fg-muted"
                        >
                          {sym}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded border border-line bg-canvas-subtle/40 p-3">
                <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
                  Append-only evidence ({selected.evidence.length})
                </div>
                <div className="mt-2 space-y-2">
                  {selected.evidence.map((ev, idx) => {
                    const summary = summarizeConflictEvidence(ev);
                    return (
                      <div
                        key={idx}
                        className="rounded border border-line-muted bg-canvas-inset p-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-medium text-fg">{summary.title}</span>
                          {summary.precision && (
                            <span className="rounded bg-canvas-subtle px-1.5 py-0.5 font-mono text-[9px] text-fg-muted">
                              {summary.precision}
                            </span>
                          )}
                          {summary.deviceId && (
                            <span className="ml-auto font-mono text-[10px] text-fg-subtle">
                              device {shortId(summary.deviceId)}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-[11px] text-fg-muted">{summary.detail}</div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {history.length > 0 && (
                <div className="rounded border border-line bg-canvas-subtle/40 p-3">
                  <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
                    Audit history ({history.length})
                  </div>
                  <ul className="mt-2 space-y-1.5 text-[11px]">
                    {history.map((h) => (
                      <li key={h.id} className="flex items-center gap-2 text-fg-muted">
                        <span className="font-mono text-[10px] text-fg-subtle">
                          {formatClock(h.ts)}
                        </span>
                        <span className="rounded bg-canvas-inset px-1.5 py-0.5 font-mono text-[10px] text-fg">
                          {h.type}
                        </span>
                        <span className="text-[10px] text-fg-subtle">{actorLabel(h.actor)}</span>
                        {typeof h.payload.note === 'string' && h.payload.note && (
                          <span className="truncate italic text-fg-muted">"{h.payload.note}"</span>
                        )}
                        <span className="ml-auto font-mono text-[10px] text-fg-subtle">
                          epoch {h.detection_epoch}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {selected.state === 'open' && (
                <div className="rounded border border-line bg-canvas-subtle p-3">
                  <div className="text-[10px] uppercase tracking-wide text-fg-subtle">
                    Resolution (explicit human action — never auto-applied)
                  </div>
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Optional resolution or dismissal note…"
                    rows={2}
                    className="mt-2 w-full rounded border border-line bg-canvas-inset px-2.5 py-1.5 text-xs text-fg outline-none focus:border-accent"
                  />
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={acting}
                      onClick={() => void decide('resolve')}
                      className="rounded bg-accent-emphasis px-3 py-1 text-xs font-medium text-white hover:bg-accent disabled:opacity-40"
                    >
                      Resolve
                    </button>
                    <button
                      type="button"
                      disabled={acting}
                      onClick={() => void decide('dismiss')}
                      className="rounded border border-line px-3 py-1 text-xs text-fg-muted hover:border-fg hover:text-fg disabled:opacity-40"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

function LocalConflictsPanel() {
  const repos = useStore((s) => s.repos);
  const tasks = useStore((s) => s.tasks);
  const filterRepoId = useStore((s) => s.filters.repo);

  const [repoId, setRepoId] = useState('');
  const [worktrees, setWorktrees] = useState<Worktree[]>([]);
  const [baseRef, setBaseRef] = useState('');
  const [epoch, setEpoch] = useState(0);
  const [pairs, setPairs] = useState<Array<{ task_id: string; branch: string }>>([]);
  const [newTaskId, setNewTaskId] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detectResult, setDetectResult] = useState<ConflictDetectionResult | null>(null);
  const [overlapResult, setOverlapResult] = useState<OverlapResult | null>(null);

  useEffect(() => {
    if (repos.length === 0) return;
    if (filterRepoId && repos.some((r) => r.repo_id === filterRepoId)) {
      setRepoId(filterRepoId);
    } else if (!repoId || !repos.some((r) => r.repo_id === repoId)) {
      setRepoId(repos[0]!.repo_id);
    }
  }, [repos, filterRepoId, repoId]);

  useEffect(() => {
    if (!repoId) {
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
  }, [repoId]);

  const candidates = useMemo(
    () => buildTaskBranchCandidates(tasks, repoId, worktrees),
    [tasks, repoId, worktrees],
  );

  const addPair = () => {
    const t = newTaskId.trim();
    const b = newBranch.trim();
    if (!t || !b) return;
    setPairs((prev) =>
      prev.some((p) => p.task_id === t && p.branch === b)
        ? prev
        : [...prev, { task_id: t, branch: b }],
    );
    setNewTaskId('');
    setNewBranch('');
  };

  const toggleCandidate = (c: { task_id: string; branch: string }) => {
    setPairs((prev) =>
      prev.some((p) => p.task_id === c.task_id && p.branch === c.branch)
        ? prev.filter((p) => !(p.task_id === c.task_id && p.branch === c.branch))
        : [...prev, { task_id: c.task_id, branch: c.branch }],
    );
  };

  const runSweep = async (kind: 'detect' | 'overlaps' | 'both') => {
    if (!repoId || pairs.length === 0) return;
    setBusy(true);
    setError(null);
    const input = {
      tasks: pairs,
      ...(baseRef.trim() ? { base_ref: baseRef.trim() } : {}),
      epoch,
    };
    try {
      if (kind === 'detect' || kind === 'both') {
        setDetectResult(await api.detectConflicts(repoId, input));
      }
      if (kind === 'overlaps' || kind === 'both') {
        setOverlapResult(await api.detectOverlaps(repoId, input));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-canvas">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <h1 className="text-sm font-semibold text-fg">Local Conflict &amp; Overlap Detection</h1>
        <select
          aria-label="Repository"
          value={repoId}
          onChange={(e) => setRepoId(e.target.value)}
          className="rounded border border-line bg-canvas-inset px-2 py-1 text-xs text-fg outline-none"
        >
          {repos.length === 0 ? (
            <option value="">No repositories</option>
          ) : (
            repos.map((r) => (
              <option key={r.repo_id} value={r.repo_id}>
                {r.name}
              </option>
            ))
          )}
        </select>
        <input
          value={baseRef}
          onChange={(e) => setBaseRef(e.target.value)}
          placeholder="base_ref (default branch)"
          className="w-40 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
        />
        <input
          type="number"
          min={0}
          value={epoch}
          onChange={(e) => setEpoch(Number(e.target.value) || 0)}
          aria-label="Detection epoch"
          className="w-20 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
        />
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <section className="rounded border border-line bg-canvas-subtle/30 p-3">
          <div className="text-xs font-semibold text-fg">Task branches to compare</div>
          {candidates.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {candidates.map((c) => {
                const selected = pairs.some(
                  (p) => p.task_id === c.task_id && p.branch === c.branch,
                );
                return (
                  <button
                    key={`${c.task_id}:${c.branch}`}
                    type="button"
                    onClick={() => toggleCandidate(c)}
                    className={`rounded border px-2 py-1 text-[11px] ${
                      selected
                        ? 'border-accent bg-accent/15 text-accent'
                        : 'border-line bg-canvas-inset text-fg-muted hover:text-fg'
                    }`}
                  >
                    {c.title} · <span className="font-mono">{c.branch}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              value={newTaskId}
              onChange={(e) => setNewTaskId(e.target.value)}
              placeholder="task_id"
              className="w-40 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
            />
            <input
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
              placeholder="branch ref"
              className="w-48 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
            />
            <button
              type="button"
              onClick={addPair}
              disabled={!newTaskId.trim() || !newBranch.trim()}
              className="rounded border border-line px-2.5 py-1 text-[11px] text-fg hover:border-accent disabled:opacity-40"
            >
              Add branch
            </button>
            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                disabled={busy || !repoId || pairs.length === 0}
                onClick={() => void runSweep('detect')}
                className="rounded border border-line px-3 py-1 text-xs text-fg hover:border-accent disabled:opacity-40"
              >
                Detect conflicts
              </button>
              <button
                type="button"
                disabled={busy || !repoId || pairs.length === 0}
                onClick={() => void runSweep('overlaps')}
                className="rounded border border-line px-3 py-1 text-xs text-fg hover:border-accent disabled:opacity-40"
              >
                Detect overlaps
              </button>
              <button
                type="button"
                disabled={busy || !repoId || pairs.length === 0}
                onClick={() => void runSweep('both')}
                className="rounded bg-accent-emphasis px-3 py-1 text-xs font-medium text-white hover:bg-accent disabled:opacity-40"
              >
                {busy ? 'Running…' : 'Run full sweep'}
              </button>
            </div>
          </div>

          {pairs.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {pairs.map((p) => (
                <span
                  key={`${p.task_id}:${p.branch}`}
                  className="inline-flex items-center gap-1.5 rounded bg-canvas-inset px-2 py-0.5 font-mono text-[11px] text-fg-muted"
                >
                  {p.task_id}: {p.branch}
                  <button
                    type="button"
                    aria-label={`Remove ${p.branch}`}
                    onClick={() =>
                      setPairs((prev) =>
                        prev.filter((x) => !(x.task_id === p.task_id && x.branch === p.branch)),
                      )
                    }
                    className="text-fg-subtle hover:text-danger"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </section>

        {error && (
          <div
            role="alert"
            className="rounded border border-danger/40 bg-danger/10 p-3 text-xs text-danger"
          >
            {error}
          </div>
        )}

        {detectResult && (
          <section className="space-y-3 rounded border border-line bg-canvas-subtle/20 p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-fg">
                Merge-tree textual gate ({detectResult.base_ref})
              </span>
              <span className="font-mono text-[11px] text-fg-subtle">
                {detectResult.conflicts.length} conflict(s)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-line text-[10px] uppercase text-fg-subtle">
                    <th className="py-1.5 pr-3">Task</th>
                    <th className="py-1.5 pr-3">Branch</th>
                    <th className="py-1.5 pr-3">Status</th>
                    <th className="py-1.5">Conflicted paths / Error</th>
                  </tr>
                </thead>
                <tbody>
                  {detectResult.gate.map((g) => (
                    <tr key={`${g.task_id}:${g.branch}`} className="border-b border-line-muted">
                      <td className="py-1.5 pr-3 font-mono">{g.task_id}</td>
                      <td className="py-1.5 pr-3 font-mono">{g.branch}</td>
                      <td className="py-1.5 pr-3">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                            g.clean ? 'bg-success/15 text-success' : 'bg-danger/15 text-danger'
                          }`}
                        >
                          {g.clean ? 'clean' : 'conflict'}
                        </span>
                      </td>
                      <td className="py-1.5 font-mono text-[11px] text-fg-muted">
                        {g.error ??
                          (g.conflicted_paths.length > 0 ? g.conflicted_paths.join(', ') : '—')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {detectResult.conflicts.length > 0 && (
              <div className="space-y-1.5">
                {detectResult.conflicts.map((c) => (
                  <div
                    key={c.canonical_key}
                    className="rounded border border-line-muted bg-canvas-inset p-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-semibold uppercase text-attention">{c.severity}</span>
                      <span className="text-fg">{conflictKindLabel(c.kind)}</span>
                      <span className="ml-auto font-mono text-[10px] text-fg-subtle">
                        {c.task_ids.join(', ')}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-fg-muted">
                      {c.paths.join(', ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {overlapResult && (
          <section className="space-y-3 rounded border border-line bg-canvas-subtle/20 p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-fg">
                L1/L2 Symbol Overlaps &amp; Signature Impacts
              </span>
              <span className="font-mono text-[11px] text-fg-subtle">
                {overlapResult.overlaps.length} overlaps · {overlapResult.impacts.length} impacts ·{' '}
                {Math.round(overlapResult.duration_ms)}ms
              </span>
            </div>

            {overlapResult.overlaps.length === 0 && overlapResult.impacts.length === 0 ? (
              <div className="text-xs text-fg-subtle">
                No symbol overlaps or signature impacts detected.
              </div>
            ) : (
              <div className="space-y-2">
                {overlapResult.overlaps.map((ov) => (
                  <div
                    key={ov.canonical_key}
                    className="rounded border border-attention/30 bg-canvas-inset p-2.5 text-xs"
                  >
                    <div className="font-mono text-[11px] text-attention">
                      Symbol overlap: {ov.branch_a} ↔ {ov.branch_b}
                    </div>
                    <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-fg-muted">
                      {ov.symbols.map((s, idx) => (
                        <li key={idx}>
                          {s.file_path} · {s.kind} {s.container ? `${s.container}.` : ''}
                          {s.name} ({s.change_a} / {s.change_b})
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}

                {overlapResult.impacts.map((imp) => (
                  <div
                    key={imp.canonical_key}
                    className="rounded border border-line-muted bg-canvas-inset p-2.5 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-fg">
                        Signature impact: {imp.name} ({imp.file_path})
                      </span>
                      <span className="rounded bg-canvas-subtle px-1.5 py-0.5 font-mono text-[9px] text-fg-muted">
                        {imp.precision}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[10px] text-fg-subtle">
                      {imp.old_signature ?? '(none)'} → {imp.new_signature ?? '(removed)'}
                    </div>
                    {imp.callers.length > 0 && (
                      <div className="mt-1 font-mono text-[10px] text-fg-muted">
                        Callers: {imp.callers.map((c) => `${c.file_path}:${c.line}`).join(', ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}

/**
 * Conflict resolution view: server conflict cards with evidence trail & Resolve/Dismiss
 * in team mode, and local merge-tree + L1/L2 symbol overlap detection in local mode.
 */
export function ConflictsView() {
  const mode = useStore((s) => s.mode);
  return mode === 'team' ? <TeamConflictsPanel /> : <LocalConflictsPanel />;
}
