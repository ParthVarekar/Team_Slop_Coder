import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import { useStore } from '../store/useStore.js';
import { shortId } from '../lib/format.js';
import type { RepoChange, RepoDiff, Worktree } from '../lib/types.js';
import { DiffViewer, formatDiffBytes, type DiffViewMode } from './DiffViewer.js';
import { ChevronIcon, RefreshIcon, ReposIcon, SearchIcon } from './icons.js';

export type { RepoChange } from '../lib/types.js';
export type RepoChangeKind = RepoChange['change_kind'];

export interface FileTreeDirNode {
  kind: 'dir';
  name: string;
  path: string;
  added: number;
  removed: number;
  fileCount: number;
  children: FileTreeNode[];
}

export interface FileTreeFileNode {
  kind: 'file';
  name: string;
  path: string;
  change: RepoChange;
}

export type FileTreeNode = FileTreeDirNode | FileTreeFileNode;

export interface ChangeSummary {
  files: number;
  added: number;
  removed: number;
  totalBytes: number;
  binaryCount: number;
}

/** Returns short badge label and Primer dark color class for a git change kind. */
export function changeKindMeta(kind: RepoChangeKind): {
  label: string;
  short: string;
  colorClass: string;
} {
  switch (kind) {
    case 'added':
      return { label: 'Added', short: 'A', colorClass: 'text-success' };
    case 'modified':
      return { label: 'Modified', short: 'M', colorClass: 'text-attention' };
    case 'deleted':
      return { label: 'Deleted', short: 'D', colorClass: 'text-danger' };
    case 'renamed':
      return { label: 'Renamed', short: 'R', colorClass: 'text-accent' };
    case 'untracked':
      return { label: 'Untracked', short: 'U', colorClass: 'text-fg-muted' };
  }
}

/** Filters repo changes by path substring and optional change kind. */
export function filterChanges(
  changes: readonly RepoChange[],
  query: string,
  kindFilter: RepoChangeKind | 'all' = 'all',
): RepoChange[] {
  const q = query.trim().toLowerCase();
  return changes.filter((c) => {
    if (kindFilter !== 'all' && c.change_kind !== kindFilter) return false;
    if (q && !c.path.toLowerCase().includes(q)) return false;
    return true;
  });
}

/** Computes aggregate file, line, byte, and binary counts for a change list. */
export function summarizeChanges(changes: readonly RepoChange[]): ChangeSummary {
  let added = 0;
  let removed = 0;
  let totalBytes = 0;
  let binaryCount = 0;
  for (const c of changes) {
    added += c.added;
    removed += c.removed;
    totalBytes += c.bytes;
    if (c.binary) binaryCount++;
  }
  return { files: changes.length, added, removed, totalBytes, binaryCount };
}

interface MutableDir {
  name: string;
  path: string;
  dirs: Map<string, MutableDir>;
  files: FileTreeFileNode[];
}

function finalizeDir(dir: MutableDir): FileTreeDirNode {
  const dirChildren = [...dir.dirs.values()].map(finalizeDir);
  dirChildren.sort((a, b) => a.name.localeCompare(b.name));
  const fileChildren = [...dir.files].sort((a, b) => a.name.localeCompare(b.name));
  const children: FileTreeNode[] = [...dirChildren, ...fileChildren];

  // Compact single-directory chains (e.g. apps -> ui -> src becomes apps/ui/src).
  if (children.length === 1 && children[0]?.kind === 'dir') {
    const only = children[0];
    return {
      kind: 'dir',
      name: `${dir.name}/${only.name}`,
      path: only.path,
      added: only.added,
      removed: only.removed,
      fileCount: only.fileCount,
      children: only.children,
    };
  }

  let added = 0;
  let removed = 0;
  let fileCount = 0;
  for (const child of children) {
    if (child.kind === 'dir') {
      added += child.added;
      removed += child.removed;
      fileCount += child.fileCount;
    } else {
      added += child.change.added;
      removed += child.change.removed;
      fileCount += 1;
    }
  }
  return { kind: 'dir', name: dir.name, path: dir.path, added, removed, fileCount, children };
}

/** Builds a sorted, path-compacted file tree from flat changed file records. */
export function buildFileTree(changes: readonly RepoChange[]): FileTreeNode[] {
  const root: MutableDir = { name: '', path: '', dirs: new Map(), files: [] };
  for (const change of changes) {
    const clean = change.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = clean.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      let next = cursor.dirs.get(seg);
      if (!next) {
        next = {
          name: seg,
          path: cursor.path ? `${cursor.path}/${seg}` : seg,
          dirs: new Map(),
          files: [],
        };
        cursor.dirs.set(seg, next);
      }
      cursor = next;
    }
    const fileName = parts[parts.length - 1]!;
    cursor.files.push({ kind: 'file', name: fileName, path: change.path, change });
  }
  const topDirs = [...root.dirs.values()]
    .map(finalizeDir)
    .sort((a, b) => a.name.localeCompare(b.name));
  const topFiles = [...root.files].sort((a, b) => a.name.localeCompare(b.name));
  return [...topDirs, ...topFiles];
}

function TreeRows({
  nodes,
  depth,
  collapsedDirs,
  selectedPath,
  onToggleDir,
  onSelectFile,
}: {
  nodes: readonly FileTreeNode[];
  depth: number;
  collapsedDirs: ReadonlySet<string>;
  selectedPath: string | null;
  onToggleDir: (path: string) => void;
  onSelectFile: (path: string) => void;
}) {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === 'dir') {
          const collapsed = collapsedDirs.has(node.path);
          return (
            <div key={`dir:${node.path}`}>
              <button
                type="button"
                onClick={() => onToggleDir(node.path)}
                style={{ paddingLeft: `${8 + depth * 12}px` }}
                className="flex w-full items-center gap-1.5 py-1 pr-2 text-left text-[11px] text-fg-muted hover:bg-canvas-subtle/60 hover:text-fg"
              >
                <ChevronIcon
                  size={11}
                  className={`shrink-0 text-fg-subtle transition-transform ${collapsed ? '' : 'rotate-90'}`}
                />
                <span className="truncate font-mono">{node.name}</span>
                <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-fg-subtle">
                  {node.added > 0 && <span className="text-success">+{node.added}</span>}{' '}
                  {node.removed > 0 && <span className="text-danger">-{node.removed}</span>} (
                  {node.fileCount})
                </span>
              </button>
              {!collapsed && (
                <TreeRows
                  nodes={node.children}
                  depth={depth + 1}
                  collapsedDirs={collapsedDirs}
                  selectedPath={selectedPath}
                  onToggleDir={onToggleDir}
                  onSelectFile={onSelectFile}
                />
              )}
            </div>
          );
        }

        const active = selectedPath === node.path;
        const meta = changeKindMeta(node.change.change_kind);
        return (
          <button
            key={`file:${node.path}`}
            type="button"
            onClick={() => onSelectFile(node.path)}
            style={{ paddingLeft: `${20 + depth * 12}px` }}
            className={`flex w-full items-center gap-1.5 py-1 pr-2 text-left text-[11px] transition-colors ${
              active
                ? 'bg-accent/15 text-fg'
                : 'text-fg-muted hover:bg-canvas-subtle/60 hover:text-fg'
            }`}
            title={node.change.old_path ? `${node.change.old_path} → ${node.path}` : node.path}
          >
            <span
              className={`w-3 shrink-0 font-mono text-[10px] font-semibold ${meta.colorClass}`}
              title={meta.label}
            >
              {meta.short}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono">{node.name}</span>
            {node.change.binary ? (
              <span className="shrink-0 rounded bg-canvas-inset px-1 text-[9px] text-fg-subtle">
                bin
              </span>
            ) : (
              <span className="shrink-0 font-mono text-[10px] tabular-nums">
                {node.change.added > 0 && (
                  <span className="text-success">+{node.change.added}</span>
                )}
                {node.change.added > 0 && node.change.removed > 0 && ' '}
                {node.change.removed > 0 && (
                  <span className="text-danger">-{node.change.removed}</span>
                )}
              </span>
            )}
          </button>
        );
      })}
    </>
  );
}

/**
 * Workspace panel for browsing changed/untracked files across registered repos,
 * worktrees, and branches, paired with a Unified/Split DiffViewer.
 */
export function ChangesView() {
  const mode = useStore((s) => s.mode);
  const repos = useStore((s) => s.repos);
  const tasks = useStore((s) => s.tasks);
  const filterRepoId = useStore((s) => s.filters.repo);

  const [selectedRepoId, setSelectedRepoId] = useState<string>('');
  const [worktrees, setWorktrees] = useState<Worktree[]>([]);
  const [worktreeId, setWorktreeId] = useState<string>('');
  const [branch, setBranch] = useState<string>('');
  const [changes, setChanges] = useState<RepoChange[]>([]);
  const [loadingChanges, setLoadingChanges] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<RepoChangeKind | 'all'>('all');
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diff, setDiff] = useState<RepoDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<DiffViewMode>('unified');

  useEffect(() => {
    let nextId = '';
    if (repos.length === 0) {
      nextId = '';
    } else if (filterRepoId && repos.some((r) => r.repo_id === filterRepoId)) {
      nextId = filterRepoId;
    } else if (selectedRepoId && repos.some((r) => r.repo_id === selectedRepoId)) {
      nextId = selectedRepoId;
    } else {
      nextId = repos[0]!.repo_id;
    }
    if (nextId !== selectedRepoId) {
      setSelectedRepoId(nextId);
      setWorktreeId('');
      setBranch('');
      setSelectedPath(null);
    }
  }, [repos, filterRepoId, selectedRepoId]);

  useEffect(() => {
    if (!selectedRepoId || mode !== 'local') {
      setWorktrees([]);
      return;
    }
    let cancelled = false;
    void api
      .worktrees(selectedRepoId)
      .then((data) => {
        if (!cancelled) setWorktrees(data.worktrees ?? []);
      })
      .catch(() => {
        if (!cancelled) setWorktrees([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRepoId, mode]);

  const loadChanges = useCallback(async () => {
    if (!selectedRepoId || mode !== 'local') {
      setChanges([]);
      return;
    }
    setLoadingChanges(true);
    setChangesError(null);
    try {
      const data = await api.repoChanges(selectedRepoId, {
        ...(worktreeId ? { worktreeId } : {}),
        ...(branch.trim() ? { branch: branch.trim() } : {}),
      });
      const next = data.changes ?? [];
      setChanges(next);
      setSelectedPath((prev) =>
        prev && next.some((c) => c.path === prev) ? prev : (next[0]?.path ?? null),
      );
    } catch (err) {
      setChangesError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingChanges(false);
    }
  }, [selectedRepoId, worktreeId, branch, mode]);

  useEffect(() => {
    void loadChanges();
  }, [loadChanges]);

  useEffect(() => {
    if (!selectedRepoId || !selectedPath || mode !== 'local') {
      setDiff(null);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    setDiffError(null);
    void api
      .repoDiff(selectedRepoId, {
        path: selectedPath,
        ...(worktreeId ? { worktreeId } : {}),
        ...(branch.trim() ? { branch: branch.trim() } : {}),
      })
      .then((data) => {
        if (!cancelled) setDiff(data);
      })
      .catch((err) => {
        if (!cancelled) setDiffError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRepoId, selectedPath, worktreeId, branch, mode]);

  const filtered = useMemo(
    () => filterChanges(changes, query, kindFilter),
    [changes, query, kindFilter],
  );
  const tree = useMemo(() => buildFileTree(filtered), [filtered]);
  const summary = useMemo(() => summarizeChanges(filtered), [filtered]);
  const branchOptions = useMemo(() => {
    const set = new Set<string>();
    const repo = repos.find((r) => r.repo_id === selectedRepoId);
    if (repo?.default_branch) set.add(repo.default_branch);
    for (const w of worktrees) set.add(w.branch);
    for (const t of tasks) {
      if (t.branch && (!t.repo_id || t.repo_id === selectedRepoId)) set.add(t.branch);
    }
    return [...set];
  }, [repos, selectedRepoId, worktrees, tasks]);

  const toggleDir = (path: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  if (mode === 'team') {
    return (
      <main className="flex min-w-0 flex-1 flex-col items-center justify-center bg-canvas px-6 text-center">
        <ReposIcon size={30} className="mb-3 text-fg-subtle" />
        <h1 className="text-sm font-semibold text-fg">Working-tree changes require local mode</h1>
        <p className="mt-1 max-w-md text-xs leading-relaxed text-fg-muted">
          Git working-tree diffs and untracked file inspection are served directly by your local
          daemon. Switch to local mode in Connection settings to inspect local repo changes.
        </p>
      </main>
    );
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-canvas">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <h1 className="text-sm font-semibold text-fg">Changes</h1>
        <select
          aria-label="Repository"
          value={selectedRepoId}
          onChange={(e) => {
            setSelectedRepoId(e.target.value);
            setWorktreeId('');
            setBranch('');
            setSelectedPath(null);
          }}
          className="rounded border border-line bg-canvas-inset px-2 py-1 text-xs text-fg outline-none focus:border-accent"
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

        <select
          aria-label="Worktree"
          value={worktreeId}
          onChange={(e) => setWorktreeId(e.target.value)}
          className="max-w-[180px] rounded border border-line bg-canvas-inset px-2 py-1 text-xs text-fg outline-none focus:border-accent"
        >
          <option value="">Main worktree</option>
          {worktrees.map((w) => (
            <option key={w.worktree_id} value={w.worktree_id}>
              {w.branch} ({shortId(w.worktree_id)})
            </option>
          ))}
        </select>

        <input
          aria-label="Compare branch"
          list="weft-changes-branches"
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
          placeholder="Working tree (or branch ref)"
          className="w-48 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
        />
        <datalist id="weft-changes-branches">
          {branchOptions.map((b) => (
            <option key={b} value={b} />
          ))}
        </datalist>

        <span className="ml-auto font-mono text-[11px] text-fg-subtle">
          {summary.files} files · <span className="text-success">+{summary.added}</span>{' '}
          <span className="text-danger">-{summary.removed}</span> ·{' '}
          {formatDiffBytes(summary.totalBytes)}
        </span>
        <button
          type="button"
          onClick={() => void loadChanges()}
          disabled={loadingChanges || !selectedRepoId}
          title="Refresh changes"
          aria-label="Refresh changes"
          className="flex h-7 w-7 items-center justify-center rounded border border-line text-fg-muted hover:text-fg disabled:opacity-40"
        >
          <RefreshIcon size={13} />
        </button>
      </header>

      {repos.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <ReposIcon size={28} className="mb-2 text-fg-subtle" />
          <div className="text-xs font-medium text-fg-muted">No registered repositories</div>
          <p className="mt-1 text-[11px] text-fg-subtle">
            Register a local git repository in the Repositories pane to inspect working-tree diffs.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <aside className="flex w-[280px] shrink-0 flex-col border-r border-line bg-canvas-subtle/30">
            <div className="flex flex-col gap-2 border-b border-line p-2">
              <div className="relative flex items-center">
                <SearchIcon
                  size={12}
                  className="pointer-events-none absolute left-2 text-fg-subtle"
                />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter changed files…"
                  className="w-full rounded border border-line bg-canvas-inset py-1 pl-6 pr-2 text-[11px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {(['all', 'modified', 'added', 'deleted', 'renamed', 'untracked'] as const).map(
                  (k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setKindFilter(k)}
                      className={`rounded px-1.5 py-0.5 text-[10px] capitalize transition-colors ${
                        kindFilter === k
                          ? 'bg-accent/15 text-accent'
                          : 'text-fg-subtle hover:bg-canvas-subtle hover:text-fg'
                      }`}
                    >
                      {k}
                    </button>
                  ),
                )}
              </div>
            </div>

            {changesError && (
              <div
                role="alert"
                className="m-2 rounded border border-danger/40 bg-danger/10 p-2 text-[11px] text-danger"
              >
                {changesError}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto py-1">
              {loadingChanges && changes.length === 0 ? (
                <div className="px-3 py-6 text-center text-[11px] text-fg-subtle">
                  Scanning repository changes…
                </div>
              ) : tree.length === 0 ? (
                <div className="px-3 py-6 text-center text-[11px] text-fg-subtle">
                  Working tree clean — no changed files match.
                </div>
              ) : (
                <TreeRows
                  nodes={tree}
                  depth={0}
                  collapsedDirs={collapsedDirs}
                  selectedPath={selectedPath}
                  onToggleDir={toggleDir}
                  onSelectFile={setSelectedPath}
                />
              )}
            </div>
          </aside>

          <section className="min-w-0 flex-1">
            <DiffViewer
              diff={diff}
              loading={diffLoading}
              error={diffError}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
            />
          </section>
        </div>
      )}
    </main>
  );
}
