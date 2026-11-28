import { useEffect, useMemo, useState } from 'react';
import type { DiffHunk, DiffLine, RepoDiff } from '../lib/types.js';

export type { DiffHunk, DiffLine, RepoDiff } from '../lib/types.js';

export const DIFF_LINE_ONLY_BYTES = 200 * 1024;
export const DIFF_TOO_LARGE_BYTES = 1024 * 1024;
export const DEFAULT_FOLD_THRESHOLD = 6;
export const DEFAULT_CONTEXT_KEEP = 3;

export type DiffLineKind = DiffLine['kind'];
export type DiffViewMode = 'unified' | 'split';

export type FoldedDiffItem =
  | { kind: 'line'; line: DiffLine; index: number }
  | { kind: 'fold'; id: string; lines: DiffLine[]; startIndex: number };

export interface WordSegment {
  text: string;
  changed: boolean;
}

export type UnifiedDisplayRow =
  | { kind: 'fold'; id: string; count: number }
  | { kind: 'line'; line: DiffLine; segments: WordSegment[] | null; index: number };

export type SplitDisplayRow =
  | { kind: 'fold'; id: string; count: number }
  | {
      kind: 'pair';
      left: DiffLine | null;
      right: DiffLine | null;
      leftSegments: WordSegment[] | null;
      rightSegments: WordSegment[] | null;
    };

/** Formats a byte count into B, KB, or MB for diff banners. */
export function formatDiffBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseHunkHeader(line: string): DiffHunk | null {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
  if (!match) return null;
  return {
    header: line,
    old_start: Number(match[1]),
    old_lines: match[2] !== undefined ? Number(match[2]) : 1,
    new_start: Number(match[3]),
    new_lines: match[4] !== undefined ? Number(match[4]) : 1,
    lines: [],
  };
}

/** Parses unified diff text into structured hunks and line numbers. */
export function parseUnifiedDiff(raw: string): DiffHunk[] {
  const rows = raw.replace(/\r\n/g, '\n').split('\n');
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let seenOld = 0;
  let seenNew = 0;

  for (const row of rows) {
    const header = parseHunkHeader(row);
    if (header) {
      current = header;
      hunks.push(current);
      oldLine = header.old_start;
      newLine = header.new_start;
      seenOld = 0;
      seenNew = 0;
      continue;
    }
    if (!current) continue;
    if (row.startsWith('\\')) continue;
    if (row.startsWith('+')) {
      current.lines.push({
        kind: 'add',
        content: row.slice(1),
        old_line: null,
        new_line: newLine++,
      });
      seenNew++;
    } else if (row.startsWith('-')) {
      current.lines.push({
        kind: 'del',
        content: row.slice(1),
        old_line: oldLine++,
        new_line: null,
      });
      seenOld++;
    } else if (row.startsWith(' ')) {
      current.lines.push({
        kind: 'context',
        content: row.slice(1),
        old_line: oldLine++,
        new_line: newLine++,
      });
      seenOld++;
      seenNew++;
    } else if (row === '' && seenOld < current.old_lines && seenNew < current.new_lines) {
      current.lines.push({
        kind: 'context',
        content: '',
        old_line: oldLine++,
        new_line: newLine++,
      });
      seenOld++;
      seenNew++;
    } else {
      current = null;
    }
  }
  return hunks;
}

/** Folds contiguous unchanged context runs longer than `threshold` lines. */
export function foldUnchangedRuns(
  lines: readonly DiffLine[],
  threshold = DEFAULT_FOLD_THRESHOLD,
  keepContext = DEFAULT_CONTEXT_KEEP,
  prefix = 'h0',
): FoldedDiffItem[] {
  const out: FoldedDiffItem[] = [];
  let i = 0;

  while (i < lines.length) {
    const current = lines[i]!;
    if (current.kind !== 'context') {
      out.push({ kind: 'line', line: current, index: i });
      i++;
      continue;
    }
    let end = i + 1;
    while (end < lines.length && lines[end]!.kind === 'context') end++;
    const len = end - i;
    if (len <= threshold) {
      for (let j = i; j < end; j++) out.push({ kind: 'line', line: lines[j]!, index: j });
    } else {
      const leadKeep = i > 0 ? Math.min(keepContext, len) : 0;
      const trailKeep = end < lines.length ? Math.min(keepContext, len - leadKeep) : 0;
      for (let j = i; j < i + leadKeep; j++) out.push({ kind: 'line', line: lines[j]!, index: j });
      const foldStart = i + leadKeep;
      const foldEnd = end - trailKeep;
      if (foldEnd > foldStart) {
        out.push({
          kind: 'fold',
          id: `${prefix}:${foldStart}`,
          lines: lines.slice(foldStart, foldEnd),
          startIndex: foldStart,
        });
      }
      for (let j = foldEnd; j < end; j++) out.push({ kind: 'line', line: lines[j]!, index: j });
    }
    i = end;
  }
  return out;
}

function mergeSegments(tokens: readonly string[], changed: readonly boolean[]): WordSegment[] {
  const merged: WordSegment[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const text = tokens[i]!;
    const flag = changed[i] ?? false;
    const prev = merged[merged.length - 1];
    if (prev && prev.changed === flag) prev.text += text;
    else merged.push({ text, changed: flag });
  }
  return merged;
}

function fallbackWordDiff(
  a: readonly string[],
  b: readonly string[],
): { oldSegments: WordSegment[]; newSegments: WordSegment[] } {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }
  const aChanged = a.map((_, i) => i >= prefix && i < a.length - suffix);
  const bChanged = b.map((_, i) => i >= prefix && i < b.length - suffix);
  return { oldSegments: mergeSegments(a, aChanged), newSegments: mergeSegments(b, bChanged) };
}

/** Computes word-level inline diff segments between a deleted and added line. */
export function computeWordDiff(
  oldText: string,
  newText: string,
): { oldSegments: WordSegment[]; newSegments: WordSegment[] } {
  if (oldText === newText) {
    return {
      oldSegments: oldText ? [{ text: oldText, changed: false }] : [],
      newSegments: newText ? [{ text: newText, changed: false }] : [],
    };
  }
  const a = oldText.match(/(\s+|[A-Za-z0-9_]+|.)/g) ?? [];
  const b = newText.match(/(\s+|[A-Za-z0-9_]+|.)/g) ?? [];
  if (a.length * b.length > 25_000) return fallbackWordDiff(a, b);

  const cols = b.length + 1;
  const dp = new Int32Array((a.length + 1) * cols);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i * cols + j] = (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1;
      else {
        const down = dp[(i + 1) * cols + j] ?? 0;
        const right = dp[i * cols + (j + 1)] ?? 0;
        dp[i * cols + j] = down >= right ? down : right;
      }
    }
  }

  const aChanged = new Array<boolean>(a.length).fill(true);
  const bChanged = new Array<boolean>(b.length).fill(true);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      aChanged[i] = false;
      bChanged[j] = false;
      i++;
      j++;
    } else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + (j + 1)] ?? 0)) {
      i++;
    } else {
      j++;
    }
  }
  return { oldSegments: mergeSegments(a, aChanged), newSegments: mergeSegments(b, bChanged) };
}

function expandFoldedItems(
  items: readonly FoldedDiffItem[],
  expandedIds: ReadonlySet<string>,
): FoldedDiffItem[] {
  const out: FoldedDiffItem[] = [];
  for (const item of items) {
    if (item.kind === 'fold' && expandedIds.has(item.id)) {
      item.lines.forEach((line, offset) => {
        out.push({ kind: 'line', line, index: item.startIndex + offset });
      });
    } else {
      out.push(item);
    }
  }
  return out;
}

type LineItem = Extract<FoldedDiffItem, { kind: 'line' }>;

interface PairedChangeBlock {
  dels: LineItem[];
  adds: LineItem[];
  wordPairs: Map<number, { oldSegments: WordSegment[]; newSegments: WordSegment[] }>;
}

function collectChangeBlocks(
  expanded: readonly FoldedDiffItem[],
  lineOnly: boolean,
): Array<
  | { kind: 'fold'; id: string; count: number }
  | { kind: 'context'; item: LineItem }
  | { kind: 'block'; block: PairedChangeBlock }
> {
  const result: Array<
    | { kind: 'fold'; id: string; count: number }
    | { kind: 'context'; item: LineItem }
    | { kind: 'block'; block: PairedChangeBlock }
  > = [];
  let i = 0;
  while (i < expanded.length) {
    const item = expanded[i]!;
    if (item.kind === 'fold') {
      result.push({ kind: 'fold', id: item.id, count: item.lines.length });
      i++;
      continue;
    }
    if (item.line.kind === 'context') {
      result.push({ kind: 'context', item });
      i++;
      continue;
    }
    const dels: LineItem[] = [];
    const adds: LineItem[] = [];
    while (
      i < expanded.length &&
      expanded[i]!.kind === 'line' &&
      (expanded[i] as LineItem).line.kind === 'del'
    ) {
      dels.push(expanded[i] as LineItem);
      i++;
    }
    while (
      i < expanded.length &&
      expanded[i]!.kind === 'line' &&
      (expanded[i] as LineItem).line.kind === 'add'
    ) {
      adds.push(expanded[i] as LineItem);
      i++;
    }
    const wordPairs = new Map<number, { oldSegments: WordSegment[]; newSegments: WordSegment[] }>();
    if (!lineOnly) {
      const pairCount = Math.min(dels.length, adds.length);
      for (let k = 0; k < pairCount; k++) {
        wordPairs.set(k, computeWordDiff(dels[k]!.line.content, adds[k]!.line.content));
      }
    }
    result.push({ kind: 'block', block: { dels, adds, wordPairs } });
  }
  return result;
}

/** Builds unified diff rows with optional word-level inline segments and fold placeholders. */
export function buildUnifiedRows(
  items: readonly FoldedDiffItem[],
  expandedIds: ReadonlySet<string>,
  lineOnly: boolean,
): UnifiedDisplayRow[] {
  const rows: UnifiedDisplayRow[] = [];
  for (const entry of collectChangeBlocks(expandFoldedItems(items, expandedIds), lineOnly)) {
    if (entry.kind === 'fold') {
      rows.push(entry);
    } else if (entry.kind === 'context') {
      rows.push({ kind: 'line', line: entry.item.line, segments: null, index: entry.item.index });
    } else {
      entry.block.dels.forEach((d, k) => {
        rows.push({
          kind: 'line',
          line: d.line,
          segments: entry.block.wordPairs.get(k)?.oldSegments ?? null,
          index: d.index,
        });
      });
      entry.block.adds.forEach((a, k) => {
        rows.push({
          kind: 'line',
          line: a.line,
          segments: entry.block.wordPairs.get(k)?.newSegments ?? null,
          index: a.index,
        });
      });
    }
  }
  return rows;
}

/** Builds side-by-side split diff rows with aligned deleted/added pairs and fold rows. */
export function buildSplitRows(
  items: readonly FoldedDiffItem[],
  expandedIds: ReadonlySet<string>,
  lineOnly: boolean,
): SplitDisplayRow[] {
  const rows: SplitDisplayRow[] = [];
  for (const entry of collectChangeBlocks(expandFoldedItems(items, expandedIds), lineOnly)) {
    if (entry.kind === 'fold') {
      rows.push(entry);
    } else if (entry.kind === 'context') {
      rows.push({
        kind: 'pair',
        left: entry.item.line,
        right: entry.item.line,
        leftSegments: null,
        rightSegments: null,
      });
    } else {
      const total = Math.max(entry.block.dels.length, entry.block.adds.length);
      for (let k = 0; k < total; k++) {
        const pair = entry.block.wordPairs.get(k);
        rows.push({
          kind: 'pair',
          left: entry.block.dels[k]?.line ?? null,
          right: entry.block.adds[k]?.line ?? null,
          leftSegments: pair?.oldSegments ?? null,
          rightSegments: pair?.newSegments ?? null,
        });
      }
    }
  }
  return rows;
}

function renderLineContent(line: DiffLine, segments: WordSegment[] | null) {
  const body = segments
    ? segments.map((seg, idx) =>
        seg.changed ? (
          <span
            key={idx}
            className={
              line.kind === 'add'
                ? 'rounded-[2px] bg-[#165e2d] text-[#aff5b4]'
                : 'rounded-[2px] bg-[#7f1d1d] text-[#ffdcd7]'
            }
          >
            {seg.text}
          </span>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )
    : line.content;

  if (line.kind === 'add') return <ins className="no-underline">{body}</ins>;
  if (line.kind === 'del') return <del className="no-underline">{body}</del>;
  return <span>{body}</span>;
}

function FoldToggleRow({
  count,
  colSpan,
  onExpand,
}: {
  count: number;
  colSpan: number;
  onExpand: () => void;
}) {
  return (
    <tr className="border-y border-line-muted bg-canvas-subtle/60">
      <td colSpan={colSpan} className="px-3 py-1">
        <button
          type="button"
          onClick={onExpand}
          className="font-mono text-[11px] text-accent hover:underline"
        >
          Expand {count} unchanged {count === 1 ? 'line' : 'lines'}
        </button>
      </td>
    </tr>
  );
}

function UnifiedHunkTable({
  hunk,
  hunkIndex,
  expandedIds,
  lineOnly,
  onExpandFold,
}: {
  hunk: DiffHunk;
  hunkIndex: number;
  expandedIds: ReadonlySet<string>;
  lineOnly: boolean;
  onExpandFold: (id: string) => void;
}) {
  const rows = useMemo(() => {
    const folded = foldUnchangedRuns(
      hunk.lines,
      DEFAULT_FOLD_THRESHOLD,
      DEFAULT_CONTEXT_KEEP,
      `h${hunkIndex}`,
    );
    return buildUnifiedRows(folded, expandedIds, lineOnly);
  }, [hunk.lines, hunkIndex, expandedIds, lineOnly]);

  return (
    <table className="w-full border-collapse font-mono text-[12px] leading-[19px]">
      <tbody>
        {rows.map((row, idx) => {
          if (row.kind === 'fold') {
            return (
              <FoldToggleRow
                key={row.id}
                count={row.count}
                colSpan={4}
                onExpand={() => onExpandFold(row.id)}
              />
            );
          }
          const { line, segments } = row;
          const rowBg =
            line.kind === 'add'
              ? 'bg-[#04260f]'
              : line.kind === 'del'
                ? 'bg-[#490202]'
                : 'bg-canvas';
          const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
          const prefixTone =
            line.kind === 'add'
              ? 'text-success'
              : line.kind === 'del'
                ? 'text-danger'
                : 'text-fg-subtle';
          return (
            <tr key={`${hunkIndex}-${idx}`} className={rowBg}>
              <td className="w-11 select-none border-r border-line-muted/70 px-2 text-right text-[11px] tabular-nums text-fg-subtle">
                {line.old_line ?? ''}
              </td>
              <td className="w-11 select-none border-r border-line-muted/70 px-2 text-right text-[11px] tabular-nums text-fg-subtle">
                {line.new_line ?? ''}
              </td>
              <td className={`w-5 select-none text-center font-semibold ${prefixTone}`}>
                {prefix}
              </td>
              <td className="whitespace-pre-wrap break-all px-2 text-fg">
                {renderLineContent(line, segments)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function SplitCell({
  line,
  segments,
  side,
}: {
  line: DiffLine | null;
  segments: WordSegment[] | null;
  side: 'left' | 'right';
}) {
  if (!line) {
    return (
      <>
        <td className="w-11 select-none border-r border-line-muted/70 bg-canvas-inset/60 px-2" />
        <td className="w-5 select-none bg-canvas-inset/60" />
        <td
          className={`w-1/2 bg-canvas-inset/60 px-2 ${side === 'left' ? 'border-r border-line' : ''}`}
        />
      </>
    );
  }
  const bg =
    line.kind === 'add' ? 'bg-[#04260f]' : line.kind === 'del' ? 'bg-[#490202]' : 'bg-canvas';
  const lineNo = side === 'left' ? line.old_line : line.new_line;
  const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
  const prefixTone =
    line.kind === 'add' ? 'text-success' : line.kind === 'del' ? 'text-danger' : 'text-fg-subtle';

  return (
    <>
      <td
        className={`w-11 select-none border-r border-line-muted/70 px-2 text-right text-[11px] tabular-nums text-fg-subtle ${bg}`}
      >
        {lineNo ?? ''}
      </td>
      <td className={`w-5 select-none text-center font-semibold ${prefixTone} ${bg}`}>{prefix}</td>
      <td
        className={`w-1/2 whitespace-pre-wrap break-all px-2 text-fg ${bg} ${side === 'left' ? 'border-r border-line' : ''}`}
      >
        {renderLineContent(line, segments)}
      </td>
    </>
  );
}

function SplitHunkTable({
  hunk,
  hunkIndex,
  expandedIds,
  lineOnly,
  onExpandFold,
}: {
  hunk: DiffHunk;
  hunkIndex: number;
  expandedIds: ReadonlySet<string>;
  lineOnly: boolean;
  onExpandFold: (id: string) => void;
}) {
  const rows = useMemo(() => {
    const folded = foldUnchangedRuns(
      hunk.lines,
      DEFAULT_FOLD_THRESHOLD,
      DEFAULT_CONTEXT_KEEP,
      `h${hunkIndex}`,
    );
    return buildSplitRows(folded, expandedIds, lineOnly);
  }, [hunk.lines, hunkIndex, expandedIds, lineOnly]);

  return (
    <table className="w-full table-fixed border-collapse font-mono text-[12px] leading-[19px]">
      <tbody>
        {rows.map((row, idx) => {
          if (row.kind === 'fold') {
            return (
              <FoldToggleRow
                key={row.id}
                count={row.count}
                colSpan={6}
                onExpand={() => onExpandFold(row.id)}
              />
            );
          }
          return (
            <tr key={`${hunkIndex}-${idx}`}>
              <SplitCell line={row.left} segments={row.leftSegments} side="left" />
              <SplitCell line={row.right} segments={row.rightSegments} side="right" />
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export interface DiffViewerProps {
  diff: RepoDiff | null;
  loading?: boolean;
  error?: string | null;
  viewMode?: DiffViewMode;
  onViewModeChange?: (mode: DiffViewMode) => void;
}

/**
 * Renders a file diff with Unified/Split mode switching, semantic `<ins>`/`<del>`
 * markup, line-prefix cues, unchanged-run folding (>6 lines), and >200KB / >1MB /
 * binary safety notices.
 */
export function DiffViewer({
  diff,
  loading = false,
  error = null,
  viewMode: controlledMode,
  onViewModeChange,
}: DiffViewerProps) {
  const [internalMode, setInternalMode] = useState<DiffViewMode>('unified');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const mode = controlledMode ?? internalMode;

  useEffect(() => {
    setExpandedIds(new Set());
  }, [diff?.repo_id, diff?.path, diff?.ref, diff?.base_ref]);

  const setMode = (next: DiffViewMode) => {
    if (onViewModeChange) onViewModeChange(next);
    else setInternalMode(next);
  };

  const resolvedHunks = useMemo(() => {
    if (!diff) return [];
    if (diff.hunks.length > 0) return diff.hunks;
    if (diff.raw_excerpt && !diff.too_large && !diff.binary) {
      return parseUnifiedDiff(diff.raw_excerpt);
    }
    return [];
  }, [diff]);

  const allFoldIds = useMemo(() => {
    const ids: string[] = [];
    resolvedHunks.forEach((hunk, idx) => {
      for (const item of foldUnchangedRuns(
        hunk.lines,
        DEFAULT_FOLD_THRESHOLD,
        DEFAULT_CONTEXT_KEEP,
        `h${idx}`,
      )) {
        if (item.kind === 'fold') ids.push(item.id);
      }
    });
    return ids;
  }, [resolvedHunks]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-fg-muted">
        Loading diff…
      </div>
    );
  }
  if (error) {
    return (
      <div
        role="alert"
        className="m-4 rounded border border-danger/40 bg-danger/10 p-3 text-xs text-danger"
      >
        {error}
      </div>
    );
  }
  if (!diff) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-fg-subtle">
        Select a changed file to inspect its diff.
      </div>
    );
  }

  const tooLarge = diff.too_large || diff.bytes > DIFF_TOO_LARGE_BYTES;
  const lineOnly = diff.line_only || diff.bytes > DIFF_LINE_ONLY_BYTES;
  const expandFold = (id: string) =>
    setExpandedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-canvas-subtle px-3 py-2">
        <span className="truncate font-mono text-xs font-medium text-fg" title={diff.path}>
          {diff.path}
        </span>
        <span className="rounded bg-canvas-inset px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
          {diff.base_ref} → {diff.ref}
        </span>
        <span className="font-mono text-[10px] text-fg-subtle">{formatDiffBytes(diff.bytes)}</span>
        <div className="ml-auto flex items-center gap-1.5">
          {allFoldIds.length > 0 && !tooLarge && !diff.binary && (
            <button
              type="button"
              onClick={() =>
                setExpandedIds(
                  expandedIds.size >= allFoldIds.length ? new Set() : new Set(allFoldIds),
                )
              }
              className="rounded border border-line px-2 py-0.5 text-[11px] text-fg-muted hover:text-fg"
            >
              {expandedIds.size >= allFoldIds.length ? 'Collapse unchanged' : 'Expand all'}
            </button>
          )}
          <div className="inline-flex overflow-hidden rounded border border-line bg-canvas-inset">
            <button
              type="button"
              aria-pressed={mode === 'unified'}
              onClick={() => setMode('unified')}
              className={`px-2 py-0.5 text-[11px] transition-colors ${
                mode === 'unified' ? 'bg-accent/15 text-accent' : 'text-fg-muted hover:text-fg'
              }`}
            >
              Unified
            </button>
            <button
              type="button"
              aria-pressed={mode === 'split'}
              onClick={() => setMode('split')}
              className={`border-l border-line px-2 py-0.5 text-[11px] transition-colors ${
                mode === 'split' ? 'bg-accent/15 text-accent' : 'text-fg-muted hover:text-fg'
              }`}
            >
              Split
            </button>
          </div>
        </div>
      </header>

      {diff.binary ? (
        <div className="m-4 rounded border border-line bg-canvas-subtle p-4 text-xs text-fg-muted">
          <div className="font-semibold text-fg">Binary file — diff preview unavailable</div>
          <p className="mt-1 text-[11px] text-fg-subtle">
            {diff.path} ({formatDiffBytes(diff.bytes)}). Inspect locally with your binary/asset
            viewer.
          </p>
        </div>
      ) : tooLarge ? (
        <div
          role="status"
          className="m-4 rounded border border-attention/40 bg-attention/10 p-4 text-xs text-attention"
        >
          <div className="font-semibold">Diff exceeds 1 MB; inspect locally</div>
          <p className="mt-1 text-[11px] text-fg-muted">
            {diff.path} is {formatDiffBytes(diff.bytes)}. Rendering diffs larger than 1 MB is
            disabled to keep the UI responsive. Run{' '}
            <code className="rounded bg-canvas-inset px-1.5 py-0.5 font-mono text-fg">
              git diff {diff.base_ref} -- {diff.path}
            </code>{' '}
            locally.
          </p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          {lineOnly && (
            <div
              role="status"
              className="border-b border-attention/30 bg-attention/10 px-3 py-1.5 text-[11px] text-attention"
            >
              Large diff (&gt;200 KB) — line-only mode active; word-level highlighting disabled.
            </div>
          )}
          {resolvedHunks.length === 0 ? (
            diff.raw_excerpt ? (
              <pre className="whitespace-pre-wrap p-3 font-mono text-[12px] text-fg-muted">
                {diff.raw_excerpt}
              </pre>
            ) : (
              <div className="p-4 text-xs text-fg-subtle">No textual diff hunks to display.</div>
            )
          ) : (
            <div className="divide-y divide-line">
              {resolvedHunks.map((hunk, idx) => (
                <section key={`${idx}-${hunk.header}`} className="bg-canvas">
                  <div className="border-b border-line-muted bg-canvas-inset px-3 py-1 font-mono text-[11px] text-fg-muted">
                    {hunk.header}
                  </div>
                  {mode === 'unified' ? (
                    <UnifiedHunkTable
                      hunk={hunk}
                      hunkIndex={idx}
                      expandedIds={expandedIds}
                      lineOnly={lineOnly}
                      onExpandFold={expandFold}
                    />
                  ) : (
                    <SplitHunkTable
                      hunk={hunk}
                      hunkIndex={idx}
                      expandedIds={expandedIds}
                      lineOnly={lineOnly}
                      onExpandFold={expandFold}
                    />
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
