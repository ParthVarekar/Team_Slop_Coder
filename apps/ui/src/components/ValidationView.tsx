import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import { teamClient } from '../api/team.js';
import { useStore } from '../store/useStore.js';
import { formatClock, shortId } from '../lib/format.js';
import type {
  CheckEvidence,
  ContractGateConfig,
  ContractGatesResponse,
  DaemonConfigSummary,
  ValidationCheckConfig,
  ValidationRun,
  ValidationRunState,
  ValidationSelection,
} from '../lib/types.js';
import { RefreshIcon } from './icons.js';

export type {
  CheckEvidence,
  ContractGateConfig,
  ContractGatesResponse,
  DaemonConfigSummary,
  ValidationCheckConfig,
  ValidationRun,
} from '../lib/types.js';

export type Independence = ValidationRun['independence'];

/** Formats milliseconds into a compact human-readable duration string. */
export function formatDurationMs(ms: number): string {
  if (ms < 1) return '<1ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(2)}s`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${m}m ${rem}s`;
}

/**
 * Returns explicit badge and provenance wording so self-validation is never
 * confused with cross-device independent validation evidence.
 */
export function independenceMeta(
  independence: Independence,
  runnerDeviceId?: string | null,
  claimantDeviceId?: string | null,
): {
  label: string;
  className: string;
  explanation: string;
} {
  if (independence === 'independent') {
    return {
      label: 'Independent',
      className: 'border-success/40 bg-success/10 text-success',
      explanation: `Verified on ${shortId(runnerDeviceId)} (distinct from claimant ${shortId(claimantDeviceId)}). Eligible for merge admission.`,
    };
  }
  return {
    label: 'Self-validated',
    className: 'border-attention/40 bg-attention/10 text-attention',
    explanation: `Ran on claimant device (${shortId(runnerDeviceId)}). Useful local signal, NOT independent cross-device proof.`,
  };
}

/** Summarizes check outcomes across a single validation run. */
export function summarizeValidationRun(run: Pick<ValidationRun, 'checks'>): {
  total: number;
  passed: number;
  failed: number;
  timedOut: number;
  newlyFailing: number;
  durationMs: number;
} {
  let passed = 0;
  let failed = 0;
  let timedOut = 0;
  let newlyFailing = 0;
  let durationMs = 0;
  for (const c of run.checks) {
    durationMs += c.duration_ms;
    if (c.timed_out || c.exit_code === null) timedOut++;
    else if (c.exit_code === 0) passed++;
    else failed++;
    if (c.newly_failing) newlyFailing++;
  }
  return {
    total: run.checks.length,
    passed,
    failed,
    timedOut,
    newlyFailing,
    durationMs,
  };
}

/** Parses newline- or comma-separated changed file paths for TIA queries. */
export function parseChangedPathsInput(raw: string): string[] {
  const seen = new Set<string>();
  for (const token of raw.split(/[\r\n,]+/)) {
    const trimmed = token.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

/** Builds configured checks matrix rows enriched with the latest run evidence per check_id. */
export function buildMatrixRows(
  checks: readonly ValidationCheckConfig[],
  latestRun: ValidationRun | null,
): Array<{
  check: ValidationCheckConfig;
  latest: CheckEvidence | null;
}> {
  const byId = new Map<string, CheckEvidence>();
  if (latestRun) {
    for (const ev of latestRun.checks) byId.set(ev.check_id, ev);
  }
  return checks.map((check) => ({ check, latest: byId.get(check.check_id) ?? null }));
}

function runIdOf(run: ValidationRun): string {
  return run.id || run.run_id || '';
}

function runStateBadge(state: ValidationRunState): string {
  switch (state) {
    case 'passed':
      return 'bg-success/15 text-success';
    case 'failed':
    case 'error':
      return 'bg-danger/15 text-danger';
    case 'running':
      return 'bg-attention/15 text-attention';
  }
}

/**
 * Validation workspace: configured checks matrix, TIA affected-tests finder,
 * contract gates summary/runner, validation trigger, and run history with
 * expandable check evidence (independence, cache_hit, newly_failing, redacted excerpts).
 */
export function ValidationView() {
  const mode = useStore((s) => s.mode);
  const connection = useStore((s) => s.connection);
  const repos = useStore((s) => s.repos);
  const tasks = useStore((s) => s.tasks);
  const filterRepoId = useStore((s) => s.filters.repo);
  const selectedTaskId = useStore((s) => s.selectedTaskId);
  const storeConfig = useStore((s) => s.config);
  const refreshConfig = useStore((s) => s.refreshConfig);

  const [localConfig, setLocalConfig] = useState<DaemonConfigSummary | null>(null);
  const [runs, setRuns] = useState<ValidationRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [expandedChecks, setExpandedChecks] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [repoId, setRepoId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [candidate, setCandidate] = useState('HEAD');
  const [selection, setSelection] = useState<ValidationSelection>('full');
  const [runningValidation, setRunningValidation] = useState(false);

  const [historyRepoFilter, setHistoryRepoFilter] = useState('');
  const [historyTaskFilter, setHistoryTaskFilter] = useState('');

  const [tiaPathsText, setTiaPathsText] = useState('');
  const [tiaTests, setTiaTests] = useState<string[] | null>(null);
  const [tiaBusy, setTiaBusy] = useState(false);

  const [gateTool, setGateTool] = useState<ContractGateConfig['tool']>('oasdiff');
  const [gateCmd, setGateCmd] = useState('');
  const [gateArgs, setGateArgs] = useState('');
  const [gateBlocking, setGateBlocking] = useState(true);
  const [gateSummary, setGateSummary] = useState<ContractGatesResponse | null>(null);
  const [gateBusy, setGateBusy] = useState(false);

  useEffect(() => {
    if (selectedTaskId) setTaskId(selectedTaskId);
  }, [selectedTaskId]);

  useEffect(() => {
    if (repos.length === 0) return;
    if (filterRepoId && repos.some((r) => r.repo_id === filterRepoId)) setRepoId(filterRepoId);
    else if (!repoId || !repos.some((r) => r.repo_id === repoId)) setRepoId(repos[0]!.repo_id);
  }, [repos, filterRepoId, repoId]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (mode === 'team' && connection) {
        const data = await teamClient(connection).validationRuns({
          ...(historyRepoFilter ? { repoId: historyRepoFilter } : {}),
          ...(historyTaskFilter ? { taskId: historyTaskFilter } : {}),
          limit: 100,
        });
        const mapped = data.runs ?? [];
        setRuns(mapped);
        setSelectedRunId((prev) =>
          prev && mapped.some((r) => runIdOf(r) === prev)
            ? prev
            : mapped[0]
              ? runIdOf(mapped[0])
              : null,
        );
      } else {
        const [cfg, runsData] = await Promise.all([
          api.config().catch(() => null),
          api.validationRuns({
            ...(historyRepoFilter ? { repo_id: historyRepoFilter } : {}),
            ...(historyTaskFilter ? { task_id: historyTaskFilter } : {}),
            limit: 100,
          }),
        ]);
        if (cfg) setLocalConfig(cfg);
        void refreshConfig?.();
        const mapped = runsData.runs ?? [];
        setRuns(mapped);
        setSelectedRunId((prev) =>
          prev && mapped.some((r) => runIdOf(r) === prev)
            ? prev
            : mapped[0]
              ? runIdOf(mapped[0])
              : null,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [mode, connection, historyRepoFilter, historyTaskFilter, refreshConfig]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const triggerValidation = async () => {
    if (!repoId || mode !== 'local') return;
    setRunningValidation(true);
    setError(null);
    try {
      const data = await api.runValidation(repoId, {
        ...(taskId ? { task_id: taskId } : {}),
        ...(candidate.trim() ? { candidate: candidate.trim() } : {}),
        trigger: 'manual',
        selection,
      });
      await loadAll();
      setSelectedRunId(runIdOf(data.run));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningValidation(false);
    }
  };

  const runTia = async () => {
    const changed_paths = parseChangedPathsInput(tiaPathsText);
    if (!repoId || changed_paths.length === 0) return;
    setTiaBusy(true);
    setError(null);
    try {
      const data = await api.affectedTests(repoId, { changed_paths });
      setTiaTests(data.affected_tests ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTiaBusy(false);
    }
  };

  const runContractGate = async () => {
    if (!repoId || !gateCmd.trim()) return;
    setGateBusy(true);
    setError(null);
    try {
      const args = gateArgs.trim() ? gateArgs.trim().split(/\s+/) : [];
      const gate: ContractGateConfig = {
        gate_id: `${gateTool}-gate`,
        tool: gateTool,
        command: gateCmd.trim(),
        args,
        blocking: gateBlocking,
      };
      setGateSummary(await api.contractGates(repoId, [gate]));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGateBusy(false);
    }
  };

  const config = storeConfig ?? localConfig;
  const selectedRun = useMemo(
    () => runs.find((r) => runIdOf(r) === selectedRunId) ?? null,
    [runs, selectedRunId],
  );
  const matrix = useMemo(
    () => buildMatrixRows(config?.validation.checks ?? [], runs[0] ?? null),
    [config, runs],
  );

  const toggleCheck = (key: string) => {
    setExpandedChecks((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-canvas">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <h1 className="text-sm font-semibold text-fg">Validation</h1>
        <span className="font-mono text-[11px] text-fg-subtle">{runs.length} runs</span>
        <div className="ml-auto flex items-center gap-2">
          <input
            aria-label="Filter runs by repo"
            value={historyRepoFilter}
            onChange={(e) => setHistoryRepoFilter(e.target.value)}
            placeholder="Filter repo_id…"
            className="w-32 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
          />
          <input
            aria-label="Filter runs by task"
            value={historyTaskFilter}
            onChange={(e) => setHistoryTaskFilter(e.target.value)}
            placeholder="Filter task_id…"
            className="w-32 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
          />
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            aria-label="Refresh validation"
            className="flex h-7 w-7 items-center justify-center rounded border border-line text-fg-muted hover:text-fg disabled:opacity-40"
          >
            <RefreshIcon size={13} />
          </button>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="mx-4 mt-3 rounded border border-danger/40 bg-danger/10 p-2 text-xs text-danger"
        >
          {error}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="space-y-4">
          {mode === 'local' ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <section className="rounded border border-line bg-canvas-subtle/30 p-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                    Configured checks matrix
                  </h2>
                  <span className="font-mono text-[10px] text-fg-subtle">
                    timeout {config ? formatDurationMs(config.validation.timeoutMs) : '—'}
                  </span>
                </div>
                {matrix.length === 0 ? (
                  <p className="mt-2 text-xs text-fg-subtle">
                    No validation checks configured in daemon config.
                  </p>
                ) : (
                  <table className="mt-2 w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-line text-[10px] uppercase text-fg-subtle">
                        <th className="py-1 pr-2">Check</th>
                        <th className="py-1 pr-2">Selection</th>
                        <th className="py-1 pr-2">Command</th>
                        <th className="py-1">Latest</th>
                      </tr>
                    </thead>
                    <tbody>
                      {matrix.map(({ check, latest }) => (
                        <tr key={check.check_id} className="border-b border-line-muted">
                          <td className="py-1.5 pr-2 font-mono text-fg">{check.check_id}</td>
                          <td className="py-1.5 pr-2 text-[10px] uppercase text-fg-muted">
                            {check.selection}
                          </td>
                          <td className="max-w-[180px] truncate py-1.5 pr-2 font-mono text-[11px] text-fg-muted">
                            {check.command} {check.args.join(' ')}
                          </td>
                          <td className="py-1.5 font-mono text-[11px]">
                            {latest ? (
                              <span
                                className={latest.exit_code === 0 ? 'text-success' : 'text-danger'}
                              >
                                exit {latest.exit_code ?? 'timeout'} (
                                {formatDurationMs(latest.duration_ms)})
                              </span>
                            ) : (
                              <span className="text-fg-subtle">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                  <select
                    aria-label="Validation repo"
                    value={repoId}
                    onChange={(e) => setRepoId(e.target.value)}
                    className="rounded border border-line bg-canvas-inset px-2 py-1 text-[11px] text-fg outline-none"
                  >
                    {repos.map((r) => (
                      <option key={r.repo_id} value={r.repo_id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Validation task"
                    value={taskId}
                    onChange={(e) => setTaskId(e.target.value)}
                    className="max-w-[160px] rounded border border-line bg-canvas-inset px-2 py-1 text-[11px] text-fg outline-none"
                  >
                    <option value="">No task</option>
                    {tasks.map((t) => (
                      <option key={t.task_id} value={t.task_id}>
                        {t.title}
                      </option>
                    ))}
                  </select>
                  <input
                    value={candidate}
                    onChange={(e) => setCandidate(e.target.value)}
                    placeholder="HEAD / ref"
                    aria-label="Candidate ref"
                    className="w-28 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
                  />
                  <select
                    aria-label="Validation selection"
                    value={selection}
                    onChange={(e) => setSelection(e.target.value as ValidationSelection)}
                    className="rounded border border-line bg-canvas-inset px-2 py-1 text-[11px] text-fg outline-none"
                  >
                    <option value="full">full</option>
                    <option value="affected">affected</option>
                  </select>
                  <button
                    type="button"
                    disabled={runningValidation || !repoId}
                    onClick={() => void triggerValidation()}
                    className="ml-auto rounded bg-accent-emphasis px-3 py-1 text-xs font-medium text-white hover:bg-accent disabled:opacity-40"
                  >
                    {runningValidation ? 'Running…' : 'Run validation'}
                  </button>
                </div>
              </section>

              <section className="space-y-3 rounded border border-line bg-canvas-subtle/30 p-3">
                <div>
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                    TIA Affected-tests finder
                  </h2>
                  <div className="mt-2 flex gap-2">
                    <textarea
                      rows={2}
                      value={tiaPathsText}
                      onChange={(e) => setTiaPathsText(e.target.value)}
                      placeholder="Changed paths (one per line or comma-separated)…"
                      className="min-w-0 flex-1 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none focus:border-accent"
                    />
                    <button
                      type="button"
                      disabled={
                        tiaBusy || !repoId || parseChangedPathsInput(tiaPathsText).length === 0
                      }
                      onClick={() => void runTia()}
                      className="shrink-0 self-start rounded border border-line px-2.5 py-1 text-[11px] text-fg hover:border-accent disabled:opacity-40"
                    >
                      {tiaBusy ? 'Finding…' : 'Find affected'}
                    </button>
                  </div>
                  {tiaTests !== null && (
                    <div className="mt-2 rounded bg-canvas-inset p-2 font-mono text-[11px] text-fg-muted">
                      {tiaTests.length === 0
                        ? 'No affected test files found in module graph.'
                        : tiaTests.join('\n')}
                    </div>
                  )}
                </div>

                <div className="border-t border-line pt-3">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                    Contract gates
                  </h2>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Contract gate tool"
                      value={gateTool}
                      onChange={(e) => setGateTool(e.target.value as ContractGateConfig['tool'])}
                      className="rounded border border-line bg-canvas-inset px-2 py-1 text-[11px] text-fg outline-none"
                    >
                      <option value="oasdiff">oasdiff</option>
                      <option value="buf">buf</option>
                      <option value="squawk">squawk</option>
                      <option value="prisma">prisma</option>
                      <option value="custom">custom</option>
                    </select>
                    <input
                      value={gateCmd}
                      onChange={(e) => setGateCmd(e.target.value)}
                      placeholder="Command"
                      className="w-28 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
                    />
                    <input
                      value={gateArgs}
                      onChange={(e) => setGateArgs(e.target.value)}
                      placeholder="Args…"
                      className="min-w-0 flex-1 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
                    />
                    <label className="flex items-center gap-1 text-[11px] text-fg-muted">
                      <input
                        type="checkbox"
                        checked={gateBlocking}
                        onChange={(e) => setGateBlocking(e.target.checked)}
                      />
                      Blocking
                    </label>
                    <button
                      type="button"
                      disabled={gateBusy || !repoId || !gateCmd.trim()}
                      onClick={() => void runContractGate()}
                      className="rounded border border-line px-2.5 py-1 text-[11px] text-fg hover:border-accent disabled:opacity-40"
                    >
                      {gateBusy ? 'Running…' : 'Run gate'}
                    </button>
                  </div>
                  {gateSummary && (
                    <div className="mt-2 rounded border border-line-muted bg-canvas-inset p-2 text-xs">
                      <div className={gateSummary.ok ? 'text-success' : 'text-danger'}>
                        {gateSummary.ok
                          ? `Passed (${gateSummary.passed.length} gate(s))`
                          : `Blocked by ${gateSummary.blocking.length} breaking gate(s)`}
                      </div>
                      {gateSummary.results.map((r) => (
                        <div key={r.gate_id} className="mt-1 font-mono text-[11px] text-fg-muted">
                          {r.gate_id} ({r.tool}): exit {r.exit_code ?? 'timeout'} ·{' '}
                          {formatDurationMs(r.duration_ms)}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </div>
          ) : (
            <div className="rounded border border-line bg-canvas-subtle/30 px-3 py-2 text-xs text-fg-muted">
              Team server materializes daemon-produced validation evidence across devices. Checks
              execute locally on each developer or executor daemon, never on the server.
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
            <section className="overflow-hidden rounded border border-line">
              <div className="border-b border-line bg-canvas-subtle px-3 py-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                Run history
              </div>
              <ul className="max-h-[420px] divide-y divide-line-muted overflow-y-auto">
                {runs.length === 0 ? (
                  <li className="px-3 py-6 text-center text-xs text-fg-subtle">
                    No validation runs recorded yet.
                  </li>
                ) : (
                  runs.map((run) => {
                    const rid = runIdOf(run);
                    const active = selectedRun ? rid === runIdOf(selectedRun) : false;
                    const ind = independenceMeta(
                      run.independence,
                      run.runner_device_id,
                      run.claimant_device_id,
                    );
                    const sum = summarizeValidationRun(run);
                    return (
                      <li key={rid}>
                        <button
                          type="button"
                          onClick={() => setSelectedRunId(rid)}
                          className={`flex w-full flex-col gap-1 px-3 py-2 text-left ${
                            active ? 'bg-canvas-subtle' : 'hover:bg-canvas-subtle/50'
                          }`}
                        >
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase ${runStateBadge(run.state)}`}
                            >
                              {run.state}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[9px] ${ind.className}`}
                            >
                              {ind.label}
                            </span>
                            {run.cache_hit && (
                              <span className="rounded bg-canvas-inset px-1.5 py-0.5 font-mono text-[9px] text-accent">
                                cache hit
                              </span>
                            )}
                            <span className="ml-auto font-mono text-[10px] text-fg-subtle">
                              {shortId(rid)}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 font-mono text-[11px] text-fg-muted">
                            <span>{run.trigger}</span>
                            <span>·</span>
                            <span>
                              {sum.passed}/{sum.total} passed
                            </span>
                            <span className="ml-auto text-[10px] text-fg-subtle">
                              {formatClock(run.started_at)}
                            </span>
                          </div>
                        </button>
                      </li>
                    );
                  })
                )}
              </ul>
            </section>

            <section className="rounded border border-line bg-canvas-subtle/20 p-3">
              {!selectedRun ? (
                <div className="flex h-48 items-center justify-center text-xs text-fg-subtle">
                  Select a validation run to inspect check evidence and logs.
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2 border-b border-line pb-2">
                    <span className="font-mono text-xs font-semibold text-fg">
                      {runIdOf(selectedRun)}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${runStateBadge(selectedRun.state)}`}
                    >
                      {selectedRun.state}
                    </span>
                    {(() => {
                      const ind = independenceMeta(
                        selectedRun.independence,
                        selectedRun.runner_device_id,
                        selectedRun.claimant_device_id,
                      );
                      return (
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${ind.className}`}
                          title={ind.explanation}
                        >
                          {ind.label}
                        </span>
                      );
                    })()}
                    {selectedRun.cache_hit && (
                      <span className="rounded bg-canvas-inset px-1.5 py-0.5 font-mono text-[10px] text-accent">
                        cache_hit
                      </span>
                    )}
                    <span className="ml-auto font-mono text-[10px] text-fg-subtle">
                      candidate {shortId(selectedRun.candidate_oid)} · tree{' '}
                      {shortId(selectedRun.tree_oid)}
                    </span>
                  </div>

                  <p className="text-[11px] text-fg-muted">
                    {
                      independenceMeta(
                        selectedRun.independence,
                        selectedRun.runner_device_id,
                        selectedRun.claimant_device_id,
                      ).explanation
                    }
                  </p>

                  <div className="space-y-2">
                    {selectedRun.checks.map((c) => {
                      const key = `${runIdOf(selectedRun)}:${c.check_id}`;
                      const open = expandedChecks.has(key);
                      const ok = c.exit_code === 0 && !c.timed_out;
                      return (
                        <div key={key} className="rounded border border-line bg-canvas">
                          <button
                            type="button"
                            onClick={() => toggleCheck(key)}
                            className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-canvas-subtle/50"
                          >
                            <span className={ok ? 'text-success' : 'text-danger'}>
                              {ok ? '✓' : '✕'}
                            </span>
                            <span className="font-mono font-medium text-fg">{c.check_id}</span>
                            <span className="rounded bg-canvas-inset px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
                              exit {c.timed_out ? 'timeout' : (c.exit_code ?? 'null')}
                            </span>
                            <span className="font-mono text-[10px] text-fg-subtle">
                              {formatDurationMs(c.duration_ms)}
                            </span>
                            {c.newly_failing && (
                              <span className="rounded bg-danger/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-danger">
                                newly failing
                              </span>
                            )}
                            <span className="ml-auto font-mono text-[10px] text-fg-subtle">
                              {open ? 'Hide detail' : 'Expand'}
                            </span>
                          </button>
                          {open && (
                            <div className="space-y-2 border-t border-line-muted p-3 text-[11px]">
                              <div className="flex flex-wrap gap-4 font-mono text-fg-muted">
                                <span>cmd: {c.command_display || '—'}</span>
                                <span>selection: {c.selection}</span>
                                <span>digest: {c.log_digest || '—'}</span>
                              </div>
                              <pre className="max-h-60 overflow-auto rounded border border-line-muted bg-canvas-inset p-2.5 font-mono text-[11px] text-fg-muted">
                                {c.log_excerpt || '(empty redacted excerpt)'}
                              </pre>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}
