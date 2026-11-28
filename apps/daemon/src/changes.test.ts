import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DAEMON_MIGRATIONS, migrate, openSqlite, type SqliteDatabase } from '@weft/core';
import { makeId, parseEvent } from '@weft/protocol';
import { draftEvent } from './events.js';
import { RepoRegistry } from './repos.js';
import { Watcher } from './watcher.js';
import { WorktreeManager } from './worktrees.js';
import {
  ChangesError,
  getRepoDiff,
  listRepoChanges,
  parseUnifiedDiffHunks,
  revertCommit,
} from './changes.js';

const dirs: string[] = [];
const dbs: SqliteDatabase[] = [];
const watchers: Watcher[] = [];

function g(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

function initRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'weft-changes-repo-'));
  dirs.push(repo);
  g(repo, ['init', '-q', '-b', 'main']);
  g(repo, ['config', 'user.name', 'Test']);
  g(repo, ['config', 'user.email', 'test@example.com']);
  g(repo, ['config', 'commit.gpgsign', 'false']);
  g(repo, ['config', 'core.autocrlf', 'false']);
  writeFileSync(join(repo, 'base.txt'), 'line 1\nline 2\nline 3\n');
  writeFileSync(join(repo, 'remove-me.txt'), 'bye\n');
  g(repo, ['add', '-A']);
  g(repo, ['commit', '-q', '-m', 'base']);
  return repo;
}

function harness() {
  const db = openSqlite(':memory:');
  migrate(db, DAEMON_MIGRATIONS);
  dbs.push(db);
  const deviceId = makeId('device');
  const projectId = makeId('project');
  const source = { deviceId, projectId };
  const actor = { user_id: makeId('user'), agent: null };
  const registry = new RepoRegistry(db, { deviceId, projectId });
  const worktreeRoot = mkdtempSync(join(tmpdir(), 'weft-changes-wt-'));
  dirs.push(worktreeRoot);
  const emit = (draft: Parameters<typeof draftEvent>[1]) => {
    const env = draftEvent(source, draft);
    parseEvent(env);
    return { accepted: true, event_id: env.event_id };
  };
  const watcher = new Watcher({ registry, emit, actor, autoWip: false });
  watchers.push(watcher);
  const worktrees = new WorktreeManager(db, {
    deviceId,
    projectId,
    worktreeRoot,
    registry,
    emit,
    actor,
  });
  return { db, registry, watcher, worktrees };
}

afterEach(async () => {
  for (const w of watchers.splice(0)) await w.stop();
  for (const db of dbs.splice(0)) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      /* Windows transient handles */
    }
  }
});

describe('listRepoChanges and getRepoDiff', () => {
  it('lists working-tree and untracked changes with accurate line counts and bytes', async () => {
    const { registry } = harness();
    const repoPath = initRepo();
    const repo = await registry.register(repoPath);

    writeFileSync(join(repoPath, 'base.txt'), 'line 1\nline 2 edited\nline 3\nline 4\n');
    writeFileSync(join(repoPath, 'staged.txt'), 'alpha\nbeta\n');
    g(repoPath, ['add', 'staged.txt']);
    rmSync(join(repoPath, 'remove-me.txt'));
    mkdirSync(join(repoPath, 'src'), { recursive: true });
    writeFileSync(
      join(repoPath, 'src', 'untracked.ts'),
      'export const x = 1;\nexport const y = 2;\n',
    );
    writeFileSync(join(repoPath, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

    const result = await listRepoChanges(registry, repo.repo_id);
    expect(result.repo_id).toBe(repo.repo_id);
    expect(result.ref).toBe('working-tree');
    expect(result.base_ref).toBe('HEAD');

    const byPath = new Map(result.changes.map((c) => [c.path, c]));
    expect(byPath.get('base.txt')).toMatchObject({
      change_kind: 'modified',
      added: 2,
      removed: 1,
      binary: false,
    });
    expect(byPath.get('staged.txt')).toMatchObject({
      change_kind: 'added',
      added: 2,
      removed: 0,
      binary: false,
    });
    expect(byPath.get('remove-me.txt')).toMatchObject({
      change_kind: 'deleted',
      added: 0,
      removed: 1,
      bytes: 4,
      binary: false,
    });
    expect(byPath.get('src/untracked.ts')).toMatchObject({
      change_kind: 'untracked',
      added: 2,
      removed: 0,
      binary: false,
    });
    expect(byPath.get('blob.bin')).toMatchObject({
      change_kind: 'untracked',
      added: 0,
      removed: 0,
      bytes: 4,
      binary: true,
    });
  });

  it('lists branch diff vs default_branch and diffs files in a worktree', async () => {
    const { registry, worktrees } = harness();
    const repoPath = initRepo();
    g(repoPath, ['checkout', '-q', '-b', 'feature/one']);
    mkdirSync(join(repoPath, 'lib'), { recursive: true });
    writeFileSync(join(repoPath, 'lib', 'feat.ts'), 'export const v = 42;\n');
    g(repoPath, ['add', 'lib/feat.ts']);
    g(repoPath, ['commit', '-q', '-m', 'feature commit']);
    g(repoPath, ['checkout', '-q', 'main']);

    const repo = await registry.register(repoPath);
    const branchChanges = await listRepoChanges(registry, repo.repo_id, {
      branch: 'feature/one',
    });
    expect(branchChanges.ref).toBe('feature/one');
    expect(branchChanges.base_ref).toBe('main');
    expect(branchChanges.changes).toEqual([
      expect.objectContaining({
        path: 'lib/feat.ts',
        change_kind: 'added',
        added: 1,
        removed: 0,
        binary: false,
      }),
    ]);

    const branchDiff = await getRepoDiff(registry, repo.repo_id, {
      branch: 'feature/one',
      path: 'lib/feat.ts',
    });
    expect(branchDiff.ref).toBe('feature/one');
    expect(branchDiff.base_ref).toBe('main');
    expect(branchDiff.hunks).toHaveLength(1);
    expect(branchDiff.hunks[0]?.lines).toEqual([
      { kind: 'add', content: 'export const v = 42;', old_line: null, new_line: 1 },
    ]);

    const wt = await worktrees.provision(repo.repo_id, {
      taskId: makeId('task'),
      confirmed: true,
    });
    writeFileSync(join(wt.path, 'base.txt'), 'wt edit\nline 2\nline 3\n');
    const wtChanges = await listRepoChanges(registry, repo.repo_id, {
      worktreeId: wt.worktree_id,
      worktrees,
    });
    expect(wtChanges.worktree_id).toBe(wt.worktree_id);
    expect(wtChanges.changes.map((c) => c.path)).toEqual(['base.txt']);

    const wtDiff = await getRepoDiff(registry, repo.repo_id, {
      worktreeId: wt.worktree_id,
      worktrees,
      path: 'base.txt',
    });
    expect(wtDiff.hunks[0]?.lines[0]).toEqual({
      kind: 'del',
      content: 'line 1',
      old_line: 1,
      new_line: null,
    });
    expect(wtDiff.hunks[0]?.lines[1]).toEqual({
      kind: 'add',
      content: 'wt edit',
      old_line: null,
      new_line: 1,
    });
  });

  it('redacts secrets and applies >200KB line_only and >1MB too_large thresholds', async () => {
    const { registry } = harness();
    const repoPath = initRepo();
    const repo = await registry.register(repoPath);

    const secret = 'sk-ant-api03-' + 'A'.repeat(40);
    writeFileSync(join(repoPath, 'secret.env'), `API_KEY=${secret}\n`);
    const secretDiff = await getRepoDiff(registry, repo.repo_id, { path: 'secret.env' });
    expect(secretDiff.binary).toBe(false);
    expect(secretDiff.too_large).toBe(false);
    expect(secretDiff.line_only).toBe(false);
    expect(secretDiff.hunks[0]?.lines[0]?.content).not.toContain(secret);
    expect(secretDiff.hunks[0]?.lines[0]?.content).toContain('[REDACTED:');

    const lineOnlyText = `${'x'.repeat(100)}\n`.repeat(2500); // ~252 KB
    writeFileSync(join(repoPath, 'medium.txt'), lineOnlyText);
    const medDiff = await getRepoDiff(registry, repo.repo_id, { path: 'medium.txt' });
    expect(medDiff.bytes).toBeGreaterThan(200 * 1024);
    expect(medDiff.line_only).toBe(true);
    expect(medDiff.too_large).toBe(false);
    expect(medDiff.hunks.length).toBeGreaterThan(0);

    const hugeText = `SECRET=${secret}\n${`${'y'.repeat(100)}\n`.repeat(12000)}`; // >1.2 MB
    writeFileSync(join(repoPath, 'huge.txt'), hugeText);
    const hugeDiff = await getRepoDiff(registry, repo.repo_id, { path: 'huge.txt' });
    expect(hugeDiff.bytes).toBeGreaterThan(1024 * 1024);
    expect(hugeDiff.line_only).toBe(true);
    expect(hugeDiff.too_large).toBe(true);
    expect(hugeDiff.hunks).toEqual([]);
    expect(hugeDiff.raw_excerpt).toBeTruthy();
    expect(hugeDiff.raw_excerpt).not.toContain(secret);
  });

  it('parses unified diff hunks and rejects unsafe paths or refs', async () => {
    const { registry } = harness();
    const repoPath = initRepo();
    const repo = await registry.register(repoPath);

    const hunks = parseUnifiedDiffHunks(
      [
        'diff --git a/a.txt b/a.txt',
        'index 111..222 100644',
        '--- a/a.txt',
        '+++ b/a.txt',
        '@@ -2,3 +2,3 @@ fn main',
        ' keep',
        '-old',
        '+new',
        ' tail',
        '\\ No newline at end of file',
      ].join('\n'),
    );
    expect(hunks).toHaveLength(1);
    expect(hunks[0]?.lines).toEqual([
      { kind: 'context', content: 'keep', old_line: 2, new_line: 2 },
      { kind: 'del', content: 'old', old_line: 3, new_line: null },
      { kind: 'add', content: 'new', old_line: null, new_line: 3 },
      { kind: 'context', content: 'tail', old_line: 4, new_line: 4 },
    ]);

    await expect(
      getRepoDiff(registry, repo.repo_id, { path: '../escape.txt' }),
    ).rejects.toMatchObject({ code: 'validation' });
    await expect(
      listRepoChanges(registry, repo.repo_id, { branch: '--exec=evil' }),
    ).rejects.toMatchObject({ code: 'invalid_ref' });
    await expect(listRepoChanges(registry, 'repo_missing')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('skips or rejects untracked symlinks resolving outside the repository root', async () => {
    const { registry } = harness();
    const repoPath = initRepo();
    const outsideDir = mkdtempSync(join(tmpdir(), 'weft-changes-outside-'));
    dirs.push(outsideDir);
    const secretPath = join(outsideDir, 'secret.txt');
    writeFileSync(secretPath, 'TOP_SECRET=sk-ant-api03-leak\n');

    let linkName = 'escape.txt';
    try {
      symlinkSync(secretPath, join(repoPath, linkName));
    } catch {
      linkName = 'escape-dir';
      symlinkSync(outsideDir, join(repoPath, linkName), 'junction');
    }

    let hasInternalLink = false;
    try {
      symlinkSync(join(repoPath, 'base.txt'), join(repoPath, 'inside-link.txt'));
      hasInternalLink = true;
    } catch {
      /* file symlinks may require developer mode on Windows */
    }

    const repo = await registry.register(repoPath);
    const listed = await listRepoChanges(registry, repo.repo_id);
    expect(listed.changes.find((c) => c.path === linkName)).toBeUndefined();
    if (hasInternalLink) {
      expect(listed.changes.find((c) => c.path === 'inside-link.txt')).toBeDefined();
    }

    await expect(getRepoDiff(registry, repo.repo_id, { path: linkName })).rejects.toMatchObject({
      code: 'validation',
    });
  });
});

describe('revertCommit', () => {
  it('snapshots auto-WIP first and cleanly reverts a commit', async () => {
    const { registry, watcher } = harness();
    const repoPath = initRepo();
    writeFileSync(join(repoPath, 'app.txt'), 'good\n');
    g(repoPath, ['add', 'app.txt']);
    g(repoPath, ['commit', '-q', '-m', 'add app']);

    writeFileSync(join(repoPath, 'app.txt'), 'bad\n');
    g(repoPath, ['add', 'app.txt']);
    g(repoPath, ['commit', '-q', '-m', 'break app']);
    const culpritOid = g(repoPath, ['rev-parse', 'HEAD']);

    const repo = await registry.register(repoPath);
    // Uncommitted change in an unrelated file is preserved in auto-WIP before reverting.
    writeFileSync(join(repoPath, 'scratch.txt'), 'uncommitted wip\n');

    const result = await revertCommit(registry, watcher, repo.repo_id, { commitOid: culpritOid });
    expect(result.ok).toBe(true);
    expect(result.commit_oid).toBe(culpritOid);
    expect(result.revert_oid).toMatch(/^[0-9a-f]{40}$/);
    expect(result.wip).not.toBeNull();
    expect(result.wip?.ref).toBe(repo.wip_ref);
    expect(g(repoPath, ['show', `${repo.wip_ref}:scratch.txt`])).toBe('uncommitted wip');
    expect(g(repoPath, ['show', 'HEAD:app.txt'])).toBe('good');
    expect(g(repoPath, ['status', '--porcelain', 'app.txt'])).toBe('');
  });

  it('aborts revert cleanly and throws 409 conflict without leaving dirty conflicts', async () => {
    const { registry, watcher } = harness();
    const repoPath = initRepo();
    writeFileSync(join(repoPath, 'conflict.txt'), 'v1\n');
    g(repoPath, ['add', 'conflict.txt']);
    g(repoPath, ['commit', '-q', '-m', 'v1']);

    writeFileSync(join(repoPath, 'conflict.txt'), 'v2\n');
    g(repoPath, ['add', 'conflict.txt']);
    g(repoPath, ['commit', '-q', '-m', 'v2']);
    const targetOid = g(repoPath, ['rev-parse', 'HEAD']);

    writeFileSync(join(repoPath, 'conflict.txt'), 'v3\n');
    g(repoPath, ['add', 'conflict.txt']);
    g(repoPath, ['commit', '-q', '-m', 'v3']);
    const headBefore = g(repoPath, ['rev-parse', 'HEAD']);

    const repo = await registry.register(repoPath);
    let caught: unknown;
    try {
      await revertCommit(registry, watcher, repo.repo_id, { commitOid: targetOid });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ChangesError);
    expect((caught as ChangesError).code).toBe('conflict');
    expect((caught as ChangesError).conflictedPaths).toContain('conflict.txt');
    expect(g(repoPath, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(g(repoPath, ['status', '--porcelain'])).toBe('');
    expect(existsSync(join(repoPath, '.git', 'REVERT_HEAD'))).toBe(false);
  });
});
