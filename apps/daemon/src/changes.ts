import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { headOid, mergeBase, redact, revParse, type AutoWipResult } from '@weft/core';
import type { RepoRecord, RepoRegistry } from './repos.js';
import type { Watcher } from './watcher.js';
import type { WorktreeManager, WorktreeRecord } from './worktrees.js';

const EMPTY_TREE_OID = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const LINE_ONLY_BYTES = 200 * 1024;
const MAX_DIFF_BYTES = 1024 * 1024;
const RAW_EXCERPT_BYTES = 4096;
const BINARY_PROBE_BYTES = 8192;
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const OID_RE = /^[0-9a-f]{4,64}$/i;
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export type RepoChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';

export interface RepoChangeEntry {
  path: string;
  change_kind: RepoChangeKind;
  added: number;
  removed: number;
  bytes: number;
  binary: boolean;
  old_path?: string;
}

export interface RepoChangesResult {
  repo_id: string;
  ref: string;
  base_ref: string;
  worktree_id?: string;
  changes: RepoChangeEntry[];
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

export interface RepoDiffResult {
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
  ok: true;
  commit_oid: string;
  revert_oid: string;
  wip: AutoWipResult | null;
  worktree_id?: string;
}

export interface RepoChangesOptions {
  worktreeId?: string | undefined;
  branch?: string | undefined;
  worktrees?: Pick<WorktreeManager, 'get'> | undefined;
  binary?: string | undefined;
}

export interface RepoDiffOptions {
  path: string;
  worktreeId?: string | undefined;
  branch?: string | undefined;
  worktrees?: Pick<WorktreeManager, 'get'> | undefined;
  binary?: string | undefined;
}

export interface RevertCommitOptions {
  commitOid: string;
  worktreeId?: string | undefined;
  worktrees?: Pick<WorktreeManager, 'get' | 'snapshotWip'> | undefined;
  binary?: string | undefined;
}

export type ChangesErrorCode = 'not_found' | 'conflict' | 'invalid_ref' | 'validation' | 'git';

/** Typed error for repo change inspection, diffing, and revert operations. */
export class ChangesError extends Error {
  constructor(
    readonly code: ChangesErrorCode,
    message: string,
    readonly conflictedPaths?: string[],
  ) {
    super(message);
    this.name = 'ChangesError';
  }
}

interface GitExecError extends Error {
  code?: number | string | null;
  execCode?: string;
  stdout?: Buffer;
  stderr?: string;
}

function runGit(
  args: string[],
  opts: {
    cwd: string;
    binary?: string | undefined;
    maxBuffer?: number;
    env?: Record<string, string>;
  },
): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      opts.binary ?? 'git',
      args,
      {
        cwd: opts.cwd,
        shell: false,
        windowsHide: true,
        encoding: 'buffer',
        maxBuffer: opts.maxBuffer ?? GIT_MAX_BUFFER_BYTES,
        ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}),
      },
      (error, stdout, stderr) => {
        const stderrText = stderr ? stderr.toString('utf8') : '';
        if (error) {
          const err = error as NodeJS.ErrnoException & { code?: number | string | null };
          const wrapped: GitExecError = new Error(stderrText.trim() || error.message);
          wrapped.code = err.code ?? null;
          if (typeof err.code === 'string') wrapped.execCode = err.code;
          wrapped.stdout = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '');
          wrapped.stderr = stderrText;
          reject(wrapped);
          return;
        }
        resolve({
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ''),
          stderr: stderrText,
        });
      },
    );
  });
}

function validateRepoRelativePath(rawPath: string): string {
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\r') || rawPath.includes('\n')) {
    throw new ChangesError('validation', 'invalid file path');
  }
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (
    normalized.length === 0 ||
    isAbsolute(rawPath) ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized)
  ) {
    throw new ChangesError('validation', `path must be repository-relative: ${rawPath}`);
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '..' || p === '') || parts[0] === '.git') {
    throw new ChangesError('validation', `invalid repository path: ${rawPath}`);
  }
  return normalized;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

async function validateRef(
  cwd: string,
  rawRef: string,
  binary?: string,
): Promise<{ ref: string; oid: string }> {
  if (
    !rawRef ||
    rawRef.startsWith('-') ||
    rawRef.includes('..') ||
    hasControlChar(rawRef) ||
    /[\s~^:?*[\\]/.test(rawRef)
  ) {
    throw new ChangesError('invalid_ref', `invalid git ref: ${rawRef}`);
  }
  const oid = await revParse(cwd, rawRef, binary);
  if (!oid) {
    throw new ChangesError('invalid_ref', `unknown git ref: ${rawRef}`);
  }
  return { ref: rawRef, oid };
}

function resolveTargetCwd(
  registry: RepoRegistry,
  repoId: string,
  worktreeId?: string,
  worktrees?: Pick<WorktreeManager, 'get'>,
): { repo: RepoRecord; cwd: string; worktree: WorktreeRecord | null } {
  const repo = registry.get(repoId);
  if (!repo) {
    throw new ChangesError('not_found', `repo ${repoId} not found`);
  }
  if (worktreeId) {
    const wt = worktrees?.get(worktreeId);
    if (
      !wt ||
      wt.repo_id !== repoId ||
      wt.state === 'removed' ||
      wt.state === 'discarded' ||
      !existsSync(wt.path)
    ) {
      throw new ChangesError('not_found', `worktree ${worktreeId} not found`);
    }
    return { repo, cwd: wt.path, worktree: wt };
  }
  if (!existsSync(repo.root_path)) {
    throw new ChangesError('not_found', `repository directory not found: ${repo.root_path}`);
  }
  return { repo, cwd: repo.root_path, worktree: null };
}

interface ParsedStatusEntry {
  path: string;
  change_kind: Exclude<RepoChangeKind, 'untracked'>;
  old_path?: string;
}

function parseNameStatusZ(output: string): ParsedStatusEntry[] {
  const tokens = output.split('\0');
  const entries: ParsedStatusEntry[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i];
    if (!status) continue;
    const code = status[0];
    if (code === 'R' || code === 'C') {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      i += 2;
      if (!newPath) continue;
      if (code === 'R') {
        entries.push({
          path: newPath,
          change_kind: 'renamed',
          ...(oldPath ? { old_path: oldPath } : {}),
        });
      } else {
        entries.push({ path: newPath, change_kind: 'added' });
      }
      continue;
    }
    const path = tokens[i + 1];
    i += 1;
    if (!path) continue;
    let change_kind: Exclude<RepoChangeKind, 'untracked'> = 'modified';
    if (code === 'A') change_kind = 'added';
    else if (code === 'D') change_kind = 'deleted';
    entries.push({ path, change_kind });
  }
  return entries;
}

interface NumstatEntry {
  added: number;
  removed: number;
  binary: boolean;
}

function parseNumstatZ(output: string): Map<string, NumstatEntry> {
  const tokens = output.split('\0');
  const map = new Map<string, NumstatEntry>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const tab1 = token.indexOf('\t');
    const tab2 = tab1 >= 0 ? token.indexOf('\t', tab1 + 1) : -1;
    if (tab1 < 0 || tab2 < 0) continue;
    const addedStr = token.slice(0, tab1);
    const removedStr = token.slice(tab1 + 1, tab2);
    const restPath = token.slice(tab2 + 1);
    const binary = addedStr === '-' && removedStr === '-';
    const statEntry: NumstatEntry = {
      added: binary ? 0 : Number(addedStr) || 0,
      removed: binary ? 0 : Number(removedStr) || 0,
      binary,
    };
    if (restPath.length === 0) {
      // Rename/copy format under -z: `<added>\t<removed>\t\0<old>\0<new>\0`
      const newPath = tokens[i + 2];
      i += 2;
      if (newPath) map.set(newPath, statEntry);
    } else {
      map.set(restPath, statEntry);
    }
  }
  return map;
}

async function treeBlobSizes(
  cwd: string,
  ref: string,
  paths: string[],
  binary?: string,
): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  if (paths.length === 0) return sizes;
  const chunkSize = 400;
  for (let offset = 0; offset < paths.length; offset += chunkSize) {
    const chunk = paths.slice(offset, offset + chunkSize);
    try {
      const { stdout } = await runGit(['ls-tree', '-l', '-r', '-z', ref, '--', ...chunk], {
        cwd,
        binary,
      });
      for (const entry of stdout.toString('utf8').split('\0')) {
        if (!entry) continue;
        const tabIdx = entry.indexOf('\t');
        if (tabIdx < 0) continue;
        const meta = entry.slice(0, tabIdx).trim().split(/\s+/);
        const filePath = entry.slice(tabIdx + 1);
        const sizeToken = meta[3];
        if (filePath && sizeToken && sizeToken !== '-') {
          const parsed = Number(sizeToken);
          if (Number.isFinite(parsed)) sizes.set(filePath, parsed);
        }
      }
    } catch {
      /* best-effort size lookup */
    }
  }
  return sizes;
}

function resolveRealRoot(cwd: string): string {
  try {
    return realpathSync(cwd);
  } catch {
    return cwd;
  }
}

function isWithinRoot(realRoot: string, realTarget: string): boolean {
  const rel = relative(realRoot, realTarget);
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../') && !isAbsolute(rel))
  );
}

function resolveContainedPath(realRoot: string, absPath: string): string | null {
  let realTarget: string;
  try {
    realTarget = realpathSync(absPath);
  } catch {
    return null;
  }
  return isWithinRoot(realRoot, realTarget) ? realTarget : null;
}

async function fileSizeOnDisk(absPath: string): Promise<number> {
  try {
    const st = await stat(absPath);
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

async function probeUntrackedFile(
  realRoot: string,
  absPath: string,
): Promise<{
  bytes: number;
  binary: boolean;
  lines: number;
} | null> {
  const realTarget = resolveContainedPath(realRoot, absPath);
  if (!realTarget) return null;

  let stSize = 0;
  try {
    const st = await stat(realTarget);
    if (!st.isFile()) return { bytes: 0, binary: false, lines: 0 };
    stSize = st.size;
  } catch {
    return { bytes: 0, binary: false, lines: 0 };
  }
  if (stSize === 0) return { bytes: 0, binary: false, lines: 0 };

  const handle = await open(realTarget, 'r');
  try {
    const probeLen = Math.min(stSize, BINARY_PROBE_BYTES);
    const probe = Buffer.allocUnsafe(probeLen);
    const { bytesRead } = await handle.read(probe, 0, probeLen, 0);
    if (probe.subarray(0, bytesRead).includes(0)) {
      return { bytes: stSize, binary: true, lines: 0 };
    }
    if (stSize > MAX_DIFF_BYTES * 4) {
      // Avoid buffering very large untracked files just to count lines in list view.
      return { bytes: stSize, binary: false, lines: 0 };
    }
    const buf = Buffer.allocUnsafe(stSize);
    let offset = 0;
    while (offset < stSize) {
      const res = await handle.read(buf, offset, stSize - offset, offset);
      if (res.bytesRead === 0) break;
      offset += res.bytesRead;
    }
    const slice = buf.subarray(0, offset);
    if (slice.includes(0)) return { bytes: stSize, binary: true, lines: 0 };
    let lines = 0;
    for (let i = 0; i < slice.length; i++) {
      if (slice[i] === 0x0a) lines++;
    }
    if (slice.length > 0 && slice[slice.length - 1] !== 0x0a) lines++;
    return { bytes: stSize, binary: false, lines };
  } finally {
    await handle.close();
  }
}

/**
 * List working-tree + untracked changes (or branch diff vs `default_branch`)
 * for a registered repository or one of its active worktrees.
 */
export async function listRepoChanges(
  registry: RepoRegistry,
  repoId: string,
  opts: RepoChangesOptions = {},
): Promise<RepoChangesResult> {
  const { repo, cwd, worktree } = resolveTargetCwd(
    registry,
    repoId,
    opts.worktreeId,
    opts.worktrees,
  );
  const binary = opts.binary;

  if (opts.branch) {
    const target = await validateRef(cwd, opts.branch, binary);
    const baseName = repo.default_branch ?? 'HEAD';
    const base = await validateRef(cwd, baseName, binary);
    const mb = await mergeBase(cwd, base.oid, target.oid, binary);
    const compareBase = mb ?? base.oid;

    const [nameStatusOut, numstatOut] = await Promise.all([
      runGit(['diff', '--name-status', '-M', '-z', compareBase, target.oid], { cwd, binary }),
      runGit(['diff', '--numstat', '-M', '-z', compareBase, target.oid], { cwd, binary }),
    ]);

    const statuses = parseNameStatusZ(nameStatusOut.stdout.toString('utf8'));
    const numstats = parseNumstatZ(numstatOut.stdout.toString('utf8'));
    const livePaths = statuses.filter((s) => s.change_kind !== 'deleted').map((s) => s.path);
    const deletedPaths = statuses.filter((s) => s.change_kind === 'deleted').map((s) => s.path);
    const [liveSizes, deletedSizes] = await Promise.all([
      treeBlobSizes(cwd, target.oid, livePaths, binary),
      treeBlobSizes(cwd, compareBase, deletedPaths, binary),
    ]);

    const changes: RepoChangeEntry[] = statuses.map((entry) => {
      const statInfo = numstats.get(entry.path) ?? { added: 0, removed: 0, binary: false };
      const bytes =
        entry.change_kind === 'deleted'
          ? (deletedSizes.get(entry.path) ?? 0)
          : (liveSizes.get(entry.path) ?? 0);
      return {
        path: entry.path,
        change_kind: entry.change_kind,
        added: statInfo.added,
        removed: statInfo.removed,
        bytes,
        binary: statInfo.binary,
        ...(entry.old_path ? { old_path: entry.old_path } : {}),
      };
    });
    changes.sort((a, b) => a.path.localeCompare(b.path));
    return {
      repo_id: repoId,
      ref: target.ref,
      base_ref: base.ref,
      ...(worktree ? { worktree_id: worktree.worktree_id } : {}),
      changes,
    };
  }

  const head = await headOid(cwd, binary);
  const diffBase = head ? 'HEAD' : EMPTY_TREE_OID;
  const displayBase = head ? 'HEAD' : 'UNBORN';

  const [nameStatusOut, numstatOut, untrackedOut] = await Promise.all([
    runGit(['diff', '--name-status', '-M', '-z', diffBase], { cwd, binary }),
    runGit(['diff', '--numstat', '-M', '-z', diffBase], { cwd, binary }),
    runGit(['ls-files', '--others', '--exclude-standard', '-z'], { cwd, binary }),
  ]);

  const statuses = parseNameStatusZ(nameStatusOut.stdout.toString('utf8'));
  const numstats = parseNumstatZ(numstatOut.stdout.toString('utf8'));
  const deletedPaths = statuses.filter((s) => s.change_kind === 'deleted').map((s) => s.path);
  const deletedSizes = head
    ? await treeBlobSizes(cwd, head, deletedPaths, binary)
    : new Map<string, number>();

  const changes: RepoChangeEntry[] = [];
  const seen = new Set<string>();
  for (const entry of statuses) {
    seen.add(entry.path);
    const statInfo = numstats.get(entry.path) ?? { added: 0, removed: 0, binary: false };
    const bytes =
      entry.change_kind === 'deleted'
        ? (deletedSizes.get(entry.path) ?? 0)
        : await fileSizeOnDisk(join(cwd, entry.path));
    changes.push({
      path: entry.path,
      change_kind: entry.change_kind,
      added: statInfo.added,
      removed: statInfo.removed,
      bytes,
      binary: statInfo.binary,
      ...(entry.old_path ? { old_path: entry.old_path } : {}),
    });
  }

  const realRoot = resolveRealRoot(cwd);
  const untrackedPaths = untrackedOut.stdout
    .toString('utf8')
    .split('\0')
    .filter((p) => p.length > 0);
  for (const filePath of untrackedPaths) {
    if (seen.has(filePath)) continue;
    const probed = await probeUntrackedFile(realRoot, join(cwd, filePath));
    if (!probed) continue;
    changes.push({
      path: filePath,
      change_kind: 'untracked',
      added: probed.lines,
      removed: 0,
      bytes: probed.bytes,
      binary: probed.binary,
    });
  }

  changes.sort((a, b) => a.path.localeCompare(b.path));
  return {
    repo_id: repoId,
    ref: 'working-tree',
    base_ref: displayBase,
    ...(worktree ? { worktree_id: worktree.worktree_id } : {}),
    changes,
  };
}

function stripTrailingCr(text: string): string {
  return text.endsWith('\r') ? text.slice(0, -1) : text;
}

/** Parse a unified diff string into structured hunks with line numbers. */
export function parseUnifiedDiffHunks(diffText: string): DiffHunk[] {
  const rawLines = diffText.split('\n');
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i] as string;
    if (i === rawLines.length - 1 && rawLine === '') break;
    const line = stripTrailingCr(rawLine);

    if (line.startsWith('@@ ')) {
      const match = HUNK_HEADER_RE.exec(line);
      if (match) {
        const oldStart = Number(match[1]);
        const oldLines = match[2] !== undefined ? Number(match[2]) : 1;
        const newStart = Number(match[3]);
        const newLines = match[4] !== undefined ? Number(match[4]) : 1;
        current = {
          header: line,
          old_start: oldStart,
          old_lines: oldLines,
          new_start: newStart,
          new_lines: newLines,
          lines: [],
        };
        hunks.push(current);
        oldLine = oldStart;
        newLine = newStart;
        continue;
      }
    }

    if (!current) continue;
    if (line.startsWith(' ')) {
      current.lines.push({
        kind: 'context',
        content: line.slice(1),
        old_line: oldLine++,
        new_line: newLine++,
      });
    } else if (line.startsWith('+')) {
      current.lines.push({
        kind: 'add',
        content: line.slice(1),
        old_line: null,
        new_line: newLine++,
      });
    } else if (line.startsWith('-')) {
      current.lines.push({
        kind: 'del',
        content: line.slice(1),
        old_line: oldLine++,
        new_line: null,
      });
    } else if (line.startsWith('\\')) {
      // "\ No newline at end of file" marker does not emit a diff line.
      continue;
    }
  }
  return hunks;
}

async function buildUntrackedDiff(
  repoId: string,
  path: string,
  realRoot: string,
  absPath: string,
  baseRef: string,
): Promise<RepoDiffResult> {
  let realTarget: string;
  try {
    realTarget = realpathSync(absPath);
  } catch {
    throw new ChangesError('not_found', `file not found: ${path}`);
  }
  if (!isWithinRoot(realRoot, realTarget)) {
    throw new ChangesError('validation', `symlink target escapes repository root: ${path}`);
  }

  let stSize = 0;
  try {
    const st = await stat(realTarget);
    if (!st.isFile()) {
      throw new ChangesError('not_found', `file not found: ${path}`);
    }
    stSize = st.size;
  } catch (err) {
    if (err instanceof ChangesError) throw err;
    throw new ChangesError('not_found', `file not found: ${path}`);
  }

  const handle = await open(realTarget, 'r');
  try {
    const probeLen = Math.min(stSize, BINARY_PROBE_BYTES);
    const probe = Buffer.allocUnsafe(probeLen);
    const { bytesRead } = await handle.read(probe, 0, probeLen, 0);
    if (probe.subarray(0, bytesRead).includes(0)) {
      return {
        repo_id: repoId,
        path,
        ref: 'working-tree',
        base_ref: baseRef,
        bytes: stSize,
        line_only: false,
        too_large: false,
        binary: true,
        hunks: [],
      };
    }

    if (stSize > MAX_DIFF_BYTES) {
      const excerptLen = Math.min(stSize, RAW_EXCERPT_BYTES);
      const rawExcerpt = redact(
        probe.subarray(0, Math.min(bytesRead, excerptLen)).toString('utf8'),
      );
      return {
        repo_id: repoId,
        path,
        ref: 'working-tree',
        base_ref: baseRef,
        bytes: stSize,
        line_only: true,
        too_large: true,
        binary: false,
        hunks: [],
        raw_excerpt: rawExcerpt,
      };
    }

    const buf = Buffer.allocUnsafe(stSize);
    let offset = 0;
    while (offset < stSize) {
      const res = await handle.read(buf, offset, stSize - offset, offset);
      if (res.bytesRead === 0) break;
      offset += res.bytesRead;
    }
    const contentBuf = buf.subarray(0, offset);
    if (contentBuf.includes(0)) {
      return {
        repo_id: repoId,
        path,
        ref: 'working-tree',
        base_ref: baseRef,
        bytes: stSize,
        line_only: false,
        too_large: false,
        binary: true,
        hunks: [],
      };
    }

    const text = contentBuf.toString('utf8');
    if (text.length === 0) {
      return {
        repo_id: repoId,
        path,
        ref: 'working-tree',
        base_ref: baseRef,
        bytes: 0,
        line_only: false,
        too_large: false,
        binary: false,
        hunks: [],
      };
    }

    const lines = text.split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    const diffLines = lines.map((l) => `+${stripTrailingCr(l)}`);
    const header = `@@ -0,0 +1,${diffLines.length} @@`;
    const syntheticDiff = `--- /dev/null\n+++ b/${path}\n${header}\n${diffLines.join('\n')}\n`;
    const bytes = Buffer.byteLength(syntheticDiff, 'utf8');

    if (bytes > MAX_DIFF_BYTES) {
      return {
        repo_id: repoId,
        path,
        ref: 'working-tree',
        base_ref: baseRef,
        bytes,
        line_only: true,
        too_large: true,
        binary: false,
        hunks: [],
        raw_excerpt: redact(syntheticDiff.slice(0, RAW_EXCERPT_BYTES)),
      };
    }

    const redactedDiff = redact(syntheticDiff);
    return {
      repo_id: repoId,
      path,
      ref: 'working-tree',
      base_ref: baseRef,
      bytes,
      line_only: bytes > LINE_ONLY_BYTES,
      too_large: false,
      binary: false,
      hunks: parseUnifiedDiffHunks(redactedDiff),
    };
  } finally {
    await handle.close();
  }
}

/**
 * Return the unified diff + parsed hunks for a single file (working-tree/untracked
 * or branch diff vs `default_branch`). Applies secret redaction and enforces the
 * >200KB `line_only` and >1MB `too_large` thresholds from the UI specification.
 */
export async function getRepoDiff(
  registry: RepoRegistry,
  repoId: string,
  opts: RepoDiffOptions,
): Promise<RepoDiffResult> {
  const { repo, cwd } = resolveTargetCwd(registry, repoId, opts.worktreeId, opts.worktrees);
  const path = validateRepoRelativePath(opts.path);
  const binary = opts.binary;

  let ref = 'working-tree';
  let displayBase = 'HEAD';
  let diffArgs: string[];
  let targetRefForSize: string | null = null;

  if (opts.branch) {
    const target = await validateRef(cwd, opts.branch, binary);
    const baseName = repo.default_branch ?? 'HEAD';
    const base = await validateRef(cwd, baseName, binary);
    const mb = await mergeBase(cwd, base.oid, target.oid, binary);
    const compareBase = mb ?? base.oid;
    ref = target.ref;
    displayBase = base.ref;
    targetRefForSize = target.oid;
    diffArgs = ['diff', '--no-color', '--no-ext-diff', '-M', compareBase, target.oid, '--', path];
  } else {
    const untrackedCheck = await runGit(
      ['ls-files', '--others', '--exclude-standard', '-z', '--', path],
      { cwd, binary },
    );
    const head = await headOid(cwd, binary);
    displayBase = head ? 'HEAD' : 'UNBORN';
    if (untrackedCheck.stdout.toString('utf8').split('\0').includes(path)) {
      return buildUntrackedDiff(repoId, path, resolveRealRoot(cwd), join(cwd, path), displayBase);
    }
    const diffBase = head ? 'HEAD' : EMPTY_TREE_OID;
    diffArgs = ['diff', '--no-color', '--no-ext-diff', '-M', diffBase, '--', path];
  }

  let rawBuf: Buffer;
  try {
    const out = await runGit(diffArgs, { cwd, binary });
    rawBuf = out.stdout;
  } catch (err) {
    const ge = err as GitExecError;
    if (ge.execCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      const partial = ge.stdout ?? Buffer.alloc(0);
      const bytes = Math.max(partial.length, MAX_DIFF_BYTES + 1);
      const rawExcerpt = redact(partial.subarray(0, RAW_EXCERPT_BYTES).toString('utf8'));
      return {
        repo_id: repoId,
        path,
        ref,
        base_ref: displayBase,
        bytes,
        line_only: true,
        too_large: true,
        binary: false,
        hunks: [],
        raw_excerpt: rawExcerpt,
      };
    }
    throw new ChangesError('git', ge.message);
  }

  if (rawBuf.length === 0) {
    return {
      repo_id: repoId,
      path,
      ref,
      base_ref: displayBase,
      bytes: 0,
      line_only: false,
      too_large: false,
      binary: false,
      hunks: [],
    };
  }

  const rawText = rawBuf.toString('utf8');
  const hasHunk = /(?:^|\n)@@ -\d+/.test(rawText);
  const looksBinary =
    !hasHunk &&
    (/(?:^|\n)Binary files .* differ\r?(?:\n|$)/.test(rawText) ||
      /(?:^|\n)GIT binary patch\r?(?:\n|$)/.test(rawText));
  if (looksBinary) {
    let bytes = rawBuf.length;
    if (targetRefForSize) {
      const sizes = await treeBlobSizes(cwd, targetRefForSize, [path], binary);
      bytes = sizes.get(path) ?? bytes;
    } else {
      const diskSize = await fileSizeOnDisk(join(cwd, path));
      if (diskSize > 0) bytes = diskSize;
    }
    return {
      repo_id: repoId,
      path,
      ref,
      base_ref: displayBase,
      bytes,
      line_only: false,
      too_large: false,
      binary: true,
      hunks: [],
    };
  }

  const bytes = rawBuf.length;
  if (bytes > MAX_DIFF_BYTES) {
    const rawExcerpt = redact(rawBuf.subarray(0, RAW_EXCERPT_BYTES).toString('utf8'));
    return {
      repo_id: repoId,
      path,
      ref,
      base_ref: displayBase,
      bytes,
      line_only: true,
      too_large: true,
      binary: false,
      hunks: [],
      raw_excerpt: rawExcerpt,
    };
  }

  const redactedDiff = redact(rawText);
  return {
    repo_id: repoId,
    path,
    ref,
    base_ref: displayBase,
    bytes,
    line_only: bytes > LINE_ONLY_BYTES,
    too_large: false,
    binary: false,
    hunks: parseUnifiedDiffHunks(redactedDiff),
  };
}

async function gitIdentityEnv(cwd: string, binary?: string): Promise<Record<string, string>> {
  const env: Record<string, string> = { GIT_EDITOR: 'true' };
  const readCfg = async (key: string): Promise<string> => {
    try {
      const { stdout } = await runGit(['config', '--get', key], { cwd, binary });
      return stdout.toString('utf8').trim();
    } catch {
      return '';
    }
  };
  const [name, email] = await Promise.all([readCfg('user.name'), readCfg('user.email')]);
  if (!name) {
    env.GIT_AUTHOR_NAME = 'Weft';
    env.GIT_COMMITTER_NAME = 'Weft';
  }
  if (!email) {
    env.GIT_AUTHOR_EMAIL = 'weft@localhost';
    env.GIT_COMMITTER_EMAIL = 'weft@localhost';
  }
  return env;
}

/**
 * Snapshot uncommitted work to the auto-WIP ref for safety, then revert a single
 * commit cleanly in the repo (or target worktree). On any conflict, abort the
 * revert cleanly without leaving dirty conflict markers and throw ChangesError('conflict').
 */
export async function revertCommit(
  registry: RepoRegistry,
  watcher: Pick<Watcher, 'snapshotWip' | 'reconcile'>,
  repoId: string,
  opts: RevertCommitOptions,
): Promise<RevertCommitResult> {
  const { cwd, worktree } = resolveTargetCwd(registry, repoId, opts.worktreeId, opts.worktrees);
  const binary = opts.binary;

  if (!OID_RE.test(opts.commitOid)) {
    throw new ChangesError('validation', `invalid commit oid: ${opts.commitOid}`);
  }
  const commitOid = await revParse(cwd, opts.commitOid, binary);
  if (!commitOid) {
    throw new ChangesError('invalid_ref', `commit not found: ${opts.commitOid}`);
  }

  const wip =
    worktree && opts.worktrees
      ? await opts.worktrees.snapshotWip(worktree.worktree_id)
      : await watcher.snapshotWip(repoId);

  const env = await gitIdentityEnv(cwd, binary);
  try {
    await runGit(['revert', '--no-edit', commitOid], { cwd, binary, env });
  } catch (err) {
    const ge = err as GitExecError;
    const conflicted = await runGit(['diff', '--name-only', '--diff-filter=U', '-z'], {
      cwd,
      binary,
    })
      .then((out) =>
        out.stdout
          .toString('utf8')
          .split('\0')
          .filter((p) => p.length > 0),
      )
      .catch(() => [] as string[]);

    // Always clean up an in-progress revert so the working tree never stays conflicted.
    await runGit(['revert', '--abort'], { cwd, binary }).catch(() => undefined);

    const stderr = (ge.stderr ?? ge.message).trim();
    const isConflict =
      conflicted.length > 0 ||
      /conflict|could not revert|would be overwritten by merge|unmerged files|your local changes/i.test(
        stderr,
      );
    if (isConflict) {
      throw new ChangesError('conflict', stderr || `revert of ${commitOid} conflicted`, conflicted);
    }
    throw new ChangesError('invalid_ref', stderr || `git revert failed for ${commitOid}`);
  }

  const revertOid = (await headOid(cwd, binary)) ?? '';
  if (!worktree) {
    await watcher.reconcile(repoId).catch(() => undefined);
  }
  return {
    ok: true,
    commit_oid: commitOid,
    revert_oid: revertOid,
    wip,
    ...(worktree ? { worktree_id: worktree.worktree_id } : {}),
  };
}
