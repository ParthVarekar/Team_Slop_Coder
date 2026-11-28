import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../store/useStore.js';
import {
  DiffViewer,
  buildSplitRows,
  buildUnifiedRows,
  computeWordDiff,
  foldUnchangedRuns,
  formatDiffBytes,
  parseUnifiedDiff,
  type DiffLine,
  type RepoDiff,
} from './DiffViewer.js';
import {
  ChangesView,
  buildFileTree,
  changeKindMeta,
  filterChanges,
  summarizeChanges,
  type RepoChange,
} from './ChangesView.js';
import {
  ConflictsView,
  buildTaskBranchCandidates,
  conflictKindLabel,
  conflictSeverityMeta,
  filterConflictCards,
  sortConflictCards,
  summarizeConflictEvidence,
  type ConflictCard,
} from './ConflictsView.js';
import {
  ValidationView,
  buildMatrixRows,
  formatDurationMs,
  independenceMeta,
  parseChangedPathsInput,
  summarizeValidationRun,
} from './ValidationView.js';
import {
  MergeHealthView,
  collectKnownRepoIds,
  formatAttributionOverlap,
  isLeaseActive,
  mergeStateMeta,
  sortSuspectsByScore,
} from './MergeHealthView.js';
import {
  AdminSettings,
  adapterEnforcementSummary,
  fidelityBadgeClass,
  parseWebhookKindsInput,
  validateWebhookEndpoint,
} from './AdminSettings.js';
import { Inspector } from './Inspector.js';

function ctx(n: number, text = `line ${n}`): DiffLine {
  return { kind: 'context', content: text, old_line: n, new_line: n };
}

function add(n: number, text: string): DiffLine {
  return { kind: 'add', content: text, old_line: null, new_line: n };
}

function del(n: number, text: string): DiffLine {
  return { kind: 'del', content: text, old_line: n, new_line: null };
}

const INITIAL_STORE_SNAPSHOT = { ...useStore.getInitialState() };

beforeEach(() => {
  const reset = {
    mode: 'local' as const,
    connection: null,
    bootstrap: null,
    repos: [],
    tasks: [],
    events: [],
    sessions: [],
    notifications: [],
  };
  Object.assign(useStore.getInitialState(), INITIAL_STORE_SNAPSHOT, reset);
  useStore.setState(reset);
});

describe('DiffViewer pure helpers & rendering', () => {
  it('parses unified diff hunks, single-line counts, CRLF, and no-newline markers', () => {
    const raw = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 111..222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,4 @@ function demo()',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      '+const c = 4;',
      ' export { a, b };',
      '\\ No newline at end of file',
      '@@ -20 +21 @@',
      '-oldSingle',
      '+newSingle',
    ].join('\r\n');

    const hunks = parseUnifiedDiff(raw);
    expect(hunks).toHaveLength(2);
    expect(hunks[0]?.lines).toEqual([
      { kind: 'context', content: 'const a = 1;', old_line: 1, new_line: 1 },
      { kind: 'del', content: 'const b = 2;', old_line: 2, new_line: null },
      { kind: 'add', content: 'const b = 3;', old_line: null, new_line: 2 },
      { kind: 'add', content: 'const c = 4;', old_line: null, new_line: 3 },
      { kind: 'context', content: 'export { a, b };', old_line: 3, new_line: 4 },
    ]);
    expect(hunks[1]?.old_lines).toBe(1);
    expect(hunks[1]?.new_lines).toBe(1);
  });

  it('does not fold context runs of 6 or fewer lines and folds runs >6 lines', () => {
    const six = [del(1, 'old'), ctx(2), ctx(3), ctx(4), ctx(5), ctx(6), ctx(7), add(8, 'new')];
    expect(foldUnchangedRuns(six).every((item) => item.kind === 'line')).toBe(true);

    const middle = [
      del(1, 'a'),
      ctx(2),
      ctx(3),
      ctx(4),
      ctx(5),
      ctx(6),
      ctx(7),
      ctx(8),
      ctx(9),
      add(10, 'b'),
    ];
    const midFolded = foldUnchangedRuns(middle, 6, 3, 'h1');
    const foldItem = midFolded[4];
    expect(foldItem?.kind).toBe('fold');
    if (foldItem?.kind === 'fold') {
      expect(foldItem.id).toBe('h1:4');
      expect(foldItem.lines).toHaveLength(2);
    }
  });

  it('computes word-level segments and respects line-only mode in unified & split views', () => {
    const word = computeWordDiff('const count = 1;', 'const count = 42;');
    expect(word.oldSegments).toEqual([
      { text: 'const count = ', changed: false },
      { text: '1', changed: true },
      { text: ';', changed: false },
    ]);

    const lines: DiffLine[] = [
      ctx(1, 'top'),
      ctx(2, 'a'),
      ctx(3, 'b'),
      ctx(4, 'c'),
      ctx(5, 'd'),
      ctx(6, 'e'),
      ctx(7, 'f'),
      ctx(8, 'g'),
      del(9, 'const x = 1;'),
      del(10, 'const y = 2;'),
      add(9, 'const x = 9;'),
    ];
    const folded = foldUnchangedRuns(lines);
    const collapsed = buildUnifiedRows(folded, new Set(), false);
    expect(collapsed[0]).toMatchObject({ kind: 'fold', id: 'h0:0', count: 5 });

    const expanded = buildUnifiedRows(folded, new Set(['h0:0']), false);
    expect(expanded.some((r) => r.kind === 'fold')).toBe(false);

    const splitLineOnly = buildSplitRows(folded, new Set(), true);
    const pair0 = splitLineOnly[4];
    const pair1 = splitLineOnly[5];
    expect(pair0?.kind).toBe('pair');
    if (pair0?.kind === 'pair') {
      expect(pair0.leftSegments).toBeNull();
      expect(pair0.rightSegments).toBeNull();
    }
    if (pair1?.kind === 'pair') {
      expect(pair1.left?.content).toBe('const y = 2;');
      expect(pair1.right).toBeNull();
    }
  });

  it('renders semantic <ins>/<del>, Primer bg tokens, folding toggle, >200KB, >1MB, and binary notices', () => {
    const sampleDiff: RepoDiff = {
      repo_id: 'repo_1',
      path: 'src/auth.ts',
      ref: 'HEAD',
      base_ref: 'main',
      bytes: 250_000,
      line_only: true,
      too_large: false,
      binary: false,
      hunks: [
        {
          header: '@@ -1,9 +1,9 @@',
          old_start: 1,
          old_lines: 9,
          new_start: 1,
          new_lines: 9,
          lines: [
            ctx(1),
            ctx(2),
            ctx(3),
            ctx(4),
            ctx(5),
            ctx(6),
            ctx(7),
            del(8, 'const a = 1;'),
            add(8, 'const a = 2;'),
          ],
        },
      ],
    };

    const html = renderToStaticMarkup(createElement(DiffViewer, { diff: sampleDiff }));
    expect(html).toContain('<del');
    expect(html).toContain('<ins');
    expect(html).toContain('bg-[#490202]');
    expect(html).toContain('bg-[#04260f]');
    expect(html).toContain('Expand 4 unchanged lines');
    expect(html).toContain('line-only mode');

    const splitHtml = renderToStaticMarkup(
      createElement(DiffViewer, { diff: sampleDiff, viewMode: 'split' }),
    );
    expect(splitHtml).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Split<\/button>/);

    const tooLargeHtml = renderToStaticMarkup(
      createElement(DiffViewer, {
        diff: { ...sampleDiff, bytes: 1_500_000, too_large: true, hunks: [] },
      }),
    );
    expect(tooLargeHtml).toContain('Diff exceeds 1 MB; inspect locally');

    const binaryHtml = renderToStaticMarkup(
      createElement(DiffViewer, {
        diff: { ...sampleDiff, binary: true, hunks: [] },
      }),
    );
    expect(binaryHtml).toContain('Binary file');
    expect(formatDiffBytes(2048)).toBe('2.0 KB');
  });
});

describe('ChangesView helpers & rendering', () => {
  it('builds a compacted directory tree, filters, and summarizes changes', () => {
    const changes: RepoChange[] = [
      {
        path: 'apps/ui/src/App.tsx',
        change_kind: 'modified',
        added: 10,
        removed: 2,
        bytes: 300,
        binary: false,
      },
      {
        path: 'apps/ui/src/main.tsx',
        change_kind: 'added',
        added: 15,
        removed: 0,
        bytes: 200,
        binary: false,
      },
      {
        path: 'README.md',
        change_kind: 'untracked',
        added: 5,
        removed: 0,
        bytes: 100,
        binary: false,
      },
    ];
    const tree = buildFileTree(changes);
    expect(tree[0]).toMatchObject({
      kind: 'dir',
      name: 'apps/ui/src',
      added: 25,
      removed: 2,
      fileCount: 2,
    });
    expect(tree[1]).toMatchObject({ kind: 'file', name: 'README.md' });
    expect(filterChanges(changes, 'app', 'modified')).toHaveLength(1);
    expect(summarizeChanges(changes)).toEqual({
      files: 3,
      added: 30,
      removed: 2,
      totalBytes: 600,
      binaryCount: 0,
    });
    expect(changeKindMeta('deleted').short).toBe('D');

    const html = renderToStaticMarkup(createElement(ChangesView));
    expect(html).toContain('Changes');

    const repoState = {
      repos: [
        {
          repo_id: 'repo_1',
          name: 'weft',
          root_path: '/tmp/weft',
          remote_url: null,
          default_branch: 'main',
          head_oid: null,
          wip_ref: 'refs/weft/wip/dev_1',
          watcher_backend: 'poll',
          last_scan_at: null,
          last_wip_oid: null,
          state: 'active',
        },
      ],
    };
    Object.assign(useStore.getInitialState(), INITIAL_STORE_SNAPSHOT, repoState);
    useStore.setState(repoState);
    try {
      expect(renderToStaticMarkup(createElement(ChangesView))).toContain('>renamed</button>');
    } finally {
      Object.assign(useStore.getInitialState(), INITIAL_STORE_SNAPSHOT);
      useStore.setState({ repos: [] });
    }
  });
});

describe('ConflictsView helpers & rendering', () => {
  const cards: ConflictCard[] = [
    {
      id: 'c1',
      project_id: 'p1',
      canonical_key: '["file_overlap",["t1","t2"],["src/a.ts"]]',
      repo_id: 'r1',
      kind: 'file_overlap',
      task_ids: ['t1', 't2'],
      branch_a: 'feat/a',
      branch_b: 'feat/b',
      paths: ['src/a.ts'],
      symbol_ids: [],
      evidence: [
        { kind: 'diff-overlap', branch_a: 'feat/a', branch_b: 'feat/b', paths: ['src/a.ts'] },
      ],
      detection_epoch: 1,
      severity: 'warning',
      state: 'open',
      resolved_by: null,
      reopen_count: 0,
      created_at: '2026-11-28T10:00:00Z',
      last_detected_at: '2026-11-28T10:00:00Z',
      resolved_at: null,
    },
    {
      id: 'c2',
      project_id: 'p1',
      canonical_key: '["textual",["t3"],["src/b.ts"]]',
      repo_id: 'r1',
      kind: 'textual',
      task_ids: ['t3'],
      branch_a: 'main',
      branch_b: 'feat/c',
      paths: ['src/b.ts'],
      symbol_ids: [],
      evidence: [
        { kind: 'merge-tree', branch: 'feat/c', base_ref: 'main', conflicted_paths: ['src/b.ts'] },
      ],
      detection_epoch: 2,
      severity: 'blocking',
      state: 'open',
      resolved_by: null,
      reopen_count: 1,
      created_at: '2026-11-28T09:00:00Z',
      last_detected_at: '2026-11-28T09:00:00Z',
      resolved_at: null,
    },
  ];

  it('filters, sorts, and summarizes conflict cards and evidence', () => {
    const sorted = sortConflictCards(cards);
    expect(sorted.map((c) => c.id)).toEqual(['c2', 'c1']);
    expect(filterConflictCards(cards, { severity: 'blocking' })).toHaveLength(1);
    expect(filterConflictCards(cards, { search: 'feat/a' })).toHaveLength(1);
    expect(conflictSeverityMeta('blocking').label).toBe('Blocking');
    expect(conflictKindLabel('signature_impact')).toBe('Signature impact');
    expect(summarizeConflictEvidence(cards[1]!.evidence[0]!).detail).toBe('1 conflicted path(s)');
    expect(
      buildTaskBranchCandidates(
        [
          {
            task_id: 't1',
            project_id: 'p1',
            repo_id: 'r1',
            number: 1,
            title: 'Task 1',
            description: null,
            priority: 'P1',
            state: 'in_progress',
            branch: 'feat/1',
            version: 1,
            updated_at: null,
          },
        ],
        'r1',
      ),
    ).toHaveLength(1);

    const html = renderToStaticMarkup(createElement(ConflictsView));
    expect(html).toContain('Conflict');
  });
});

describe('ValidationView helpers & rendering', () => {
  it('distinguishes self vs independent validation, parses TIA paths, and summarizes runs', () => {
    const selfMeta = independenceMeta('self', 'dev_aaaa1111', 'dev_aaaa1111');
    const indMeta = independenceMeta('independent', 'dev_bbbb2222', 'dev_aaaa1111');
    expect(selfMeta.label).toBe('Self-validated');
    expect(selfMeta.explanation).toContain('NOT independent');
    expect(indMeta.label).toBe('Independent');
    expect(indMeta.explanation).toContain('Eligible');

    expect(formatDurationMs(450)).toBe('450ms');
    expect(formatDurationMs(2300)).toBe('2.30s');
    expect(parseChangedPathsInput('src/a.ts, src/b.ts\nsrc/a.ts')).toEqual([
      'src/a.ts',
      'src/b.ts',
    ]);

    const summary = summarizeValidationRun({
      checks: [
        {
          check_id: 'typecheck',
          command_display: 'tsc',
          exit_code: 0,
          duration_ms: 500,
          log_digest: 'abc',
          log_excerpt: '',
          selection: 'full',
        },
        {
          check_id: 'test',
          command_display: 'vitest',
          exit_code: 1,
          duration_ms: 1500,
          log_digest: 'def',
          log_excerpt: 'fail',
          selection: 'affected',
          newly_failing: true,
        },
      ],
    });
    expect(summary).toEqual({
      total: 2,
      passed: 1,
      failed: 1,
      timedOut: 0,
      newlyFailing: 1,
      durationMs: 2000,
    });

    const matrix = buildMatrixRows(
      [{ check_id: 'typecheck', command: 'tsc', args: ['--noEmit'], selection: 'full' }],
      null,
    );
    expect(matrix).toEqual([
      {
        check: { check_id: 'typecheck', command: 'tsc', args: ['--noEmit'], selection: 'full' },
        latest: null,
      },
    ]);

    const html = renderToStaticMarkup(createElement(ValidationView));
    expect(html).toContain('Validation');
  });
});

describe('MergeHealthView & AdminSettings helpers & rendering', () => {
  it('sorts suspects by score, evaluates lease expiry, and formats adapter enforcement limits', () => {
    expect(mergeStateMeta('ejected').label).toBe('Ejected');
    expect(
      isLeaseActive(
        {
          project_id: 'p1',
          repo_id: 'r1',
          holder_device_id: 'dev_1',
          lease_epoch: 2,
          expires_at: '2026-11-28T12:00:00Z',
          renewed_at: null,
          grace_until: '2026-11-28T12:01:00Z',
          state: 'held',
        },
        Date.parse('2026-11-28T12:00:30Z'),
      ),
    ).toBe(true);
    expect(
      isLeaseActive(
        {
          project_id: 'p1',
          repo_id: 'r1',
          holder_device_id: 'dev_1',
          lease_epoch: 2,
          expires_at: '2026-11-28T12:00:00Z',
          renewed_at: null,
          grace_until: '2026-11-28T12:01:00Z',
          state: 'held',
        },
        Date.parse('2026-11-28T12:02:00Z'),
      ),
    ).toBe(false);

    const suspects = sortSuspectsByScore([
      {
        rank: 2,
        oid: 'aaa',
        task_id: null,
        subject: 'low',
        author_name: 'a',
        overlap: 0,
        matched_paths: [],
        score: 1,
      },
      {
        rank: 1,
        oid: 'bbb',
        task_id: 't1',
        subject: 'high',
        author_name: 'b',
        overlap: 2,
        matched_paths: ['x.ts', 'y.ts'],
        score: 2_000_005,
      },
    ]);
    expect(suspects[0]?.oid).toBe('bbb');
    expect(formatAttributionOverlap(suspects[0]!)).toContain('2 matched path(s)');
    expect(
      collectKnownRepoIds({
        repos: [],
        tasks: [],
        entries: [],
        baselines: [],
        regressions: [],
        events: [
          {
            event_id: 'e1',
            v: 1,
            device_id: 'd1',
            project_id: 'p1',
            repo_id: 'repo_xyz',
            ts: '2026-11-28T10:00:00Z',
            type: 'file.changed',
            actor: { user_id: 'u1', agent: null },
            privacy: 'metadata',
            payload: {},
          },
        ],
      }),
    ).toEqual(['repo_xyz']);

    expect(
      adapterEnforcementSummary({
        provider: 'claude-code',
        adapter: 'hooks',
        version: '0.0.0',
        fidelity: 'high',
        transport: ['http'],
        enforcement: { preToolUse: true, mode: 'sync', hardBlock: true },
        emittedTypes: [],
      }).label,
    ).toBe('Hard-block enforced');
    expect(
      adapterEnforcementSummary({
        provider: 'codex',
        adapter: 'hooks',
        version: '0.0.0',
        fidelity: 'high',
        transport: ['http'],
        enforcement: { preToolUse: true, mode: 'sync', hardBlock: false },
        emittedTypes: [],
      }).label,
    ).toBe('Fail-open advisory');
    expect(fidelityBadgeClass('low')).toContain('text-danger');
    expect(parseWebhookKindsInput('approval, conflict\napproval')).toEqual([
      'approval',
      'conflict',
    ]);
    expect(validateWebhookEndpoint('ftp://bad')).toContain('http:// or https://');
    expect(validateWebhookEndpoint('https://hooks.example.com/weft')).toBeNull();

    const mergeHtml = renderToStaticMarkup(createElement(MergeHealthView));
    expect(mergeHtml).toContain('Merge Queue');
    const adminHtml = renderToStaticMarkup(createElement(AdminSettings, { onDone: () => {} }));
    expect(adminHtml).toContain('Adapters');
    expect(adminHtml).toContain('Webhooks');
  });

  it('renders team-mode views and admin tabs cleanly', () => {
    const teamState = {
      mode: 'team' as const,
      connection: {
        serverUrl: 'http://127.0.0.1:7420',
        token: 'weft_test',
        projectId: 'proj_test',
      },
    };
    // React 19 renderToStaticMarkup uses Zustand v5's getServerSnapshot (getInitialState),
    // so update both initial state (for SSR) and live state, then restore after rendering.
    Object.assign(useStore.getInitialState(), teamState);
    useStore.setState(teamState);
    try {
      expect(renderToStaticMarkup(createElement(ChangesView))).toContain(
        'Working-tree changes require local mode',
      );
      expect(renderToStaticMarkup(createElement(ConflictsView))).toContain('Conflicts');
      expect(renderToStaticMarkup(createElement(ValidationView))).toContain(
        'Team server materializes daemon-produced validation evidence',
      );
      expect(renderToStaticMarkup(createElement(MergeHealthView))).toContain('Executor lease:');
      expect(
        renderToStaticMarkup(
          createElement(AdminSettings, { onDone: () => {}, initialTab: 'webhooks' }),
        ),
      ).toContain('Create webhook');
      expect(
        renderToStaticMarkup(
          createElement(AdminSettings, { onDone: () => {}, initialTab: 'overview' }),
        ),
      ).toContain('Open Retention &amp; Compaction');
    } finally {
      Object.assign(useStore.getInitialState(), INITIAL_STORE_SNAPSHOT);
    }
  });

  it('gates TaskDetail handoff bundle strictly to local mode', () => {
    const sampleTask = {
      task_id: 'task_1',
      project_id: 'proj_test',
      repo_id: null,
      number: 1,
      title: 'Inspect me',
      description: null,
      priority: 'P1',
      state: 'done',
      branch: null,
      version: 1,
      updated_at: null,
    };

    try {
      const localState = {
        mode: 'local' as const,
        connection: null,
        tasks: [sampleTask],
        selectedTaskId: 'task_1',
      };
      Object.assign(useStore.getInitialState(), INITIAL_STORE_SNAPSHOT, localState);
      useStore.setState(localState);
      const localHtml = renderToStaticMarkup(createElement(Inspector));
      expect(localHtml).toContain('Load handoff');

      const teamState = {
        mode: 'team' as const,
        connection: {
          serverUrl: 'http://127.0.0.1:7420',
          token: 'weft_test',
          projectId: 'proj_test',
        },
        tasks: [sampleTask],
        selectedTaskId: 'task_1',
      };
      Object.assign(useStore.getInitialState(), INITIAL_STORE_SNAPSHOT, teamState);
      useStore.setState(teamState);
      const teamHtml = renderToStaticMarkup(createElement(Inspector));
      expect(teamHtml).not.toContain('Load handoff');
      expect(teamHtml).toContain(
        'Handoff bundles are generated by the local daemon in local mode.',
      );
    } finally {
      Object.assign(useStore.getInitialState(), INITIAL_STORE_SNAPSHOT);
      useStore.setState({ tasks: [], selectedTaskId: null });
    }
  });
});
