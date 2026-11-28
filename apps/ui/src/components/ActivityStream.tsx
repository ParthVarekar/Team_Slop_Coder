import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso, type ListRange, type VirtuosoHandle } from 'react-virtuoso';
import type { StreamGroup } from '../lib/group.js';
import { useStore } from '../store/useStore.js';
import { ActivityIcon, ArrowDownIcon, ChevronDownIcon, ChevronUpIcon } from './icons.js';
import { StreamGroupRow } from './StreamGroupRow.js';

function isPromptGroup(group: StreamGroup): boolean {
  return group.category === 'prompt' || group.events.some((e) => e.type === 'prompt.submitted');
}

export function ActivityStream({
  groups,
  selectedEventId,
  onSelect,
  paused,
  onPausedChange,
}: {
  groups: StreamGroup[];
  selectedEventId?: string | null;
  onSelect: (id: string) => void;
  paused: boolean;
  onPausedChange: (paused: boolean) => void;
}) {
  const virtuoso = useRef<VirtuosoHandle>(null);
  const [atBottom, setAtBottom] = useState(true);
  const visibleRange = useRef<ListRange>({ startIndex: 0, endIndex: 0 });
  const focusedGroupId = useStore((s) => s.focusedGroupId);
  const setFocusedGroupId = useStore((s) => s.setFocusedGroupId);
  const promptJumpSignal = useStore((s) => s.promptJumpSignal);
  const lastSignalTick = useRef(promptJumpSignal?.tick ?? 0);

  const promptIndices = useMemo(() => {
    const indices: number[] = [];
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g && isPromptGroup(g)) indices.push(i);
    }
    return indices;
  }, [groups]);

  const jumpPrompt = useCallback(
    (dir: -1 | 1) => {
      if (promptIndices.length === 0) return;
      const focusedIdx = focusedGroupId
        ? groups.findIndex((g) => g.id === focusedGroupId)
        : -1;
      const anchor =
        focusedIdx !== -1
          ? focusedIdx
          : dir === -1
            ? visibleRange.current.endIndex + 1
            : visibleRange.current.startIndex - 1;
      let target: number | undefined;
      if (dir === -1) {
        for (let i = promptIndices.length - 1; i >= 0; i--) {
          const candidate = promptIndices[i];
          if (candidate !== undefined && candidate < anchor) {
            target = candidate;
            break;
          }
        }
        if (target === undefined) target = promptIndices[0];
      } else {
        for (let i = 0; i < promptIndices.length; i++) {
          const candidate = promptIndices[i];
          if (candidate !== undefined && candidate > anchor) {
            target = candidate;
            break;
          }
        }
        if (target === undefined) target = promptIndices[promptIndices.length - 1];
      }
      if (target === undefined) return;
      const targetGroup = groups[target];
      if (!targetGroup) return;
      onPausedChange(true);
      setFocusedGroupId(targetGroup.id);
      virtuoso.current?.scrollToIndex({ index: target, align: 'start', behavior: 'smooth' });
    },
    [focusedGroupId, groups, onPausedChange, promptIndices, setFocusedGroupId],
  );

  useEffect(() => {
    if (promptJumpSignal && promptJumpSignal.tick !== lastSignalTick.current) {
      lastSignalTick.current = promptJumpSignal.tick;
      jumpPrompt(promptJumpSignal.dir);
    }
  }, [promptJumpSignal, jumpPrompt]);

  useEffect(() => {
    if (!paused) virtuoso.current?.scrollToIndex({ index: 'LAST', behavior: 'auto' });
  }, [groups, paused]);

  const jumpToLatest = () => {
    onPausedChange(false);
    setAtBottom(true);
    virtuoso.current?.scrollToIndex({ index: 'LAST', behavior: 'smooth' });
  };

  if (groups.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <ActivityIcon size={32} className="text-fg-subtle" />
        <div className="text-sm font-medium text-fg-muted">No activity matches</div>
        <p className="max-w-xs text-[11px] leading-relaxed text-fg-subtle">
          Events stream here in real time as agents work. Adjust filters or register a repository
          and run an agent to see activity.
        </p>
      </div>
    );
  }

  return (
    <div
      className="relative h-full"
      onWheelCapture={(event) => {
        if (!(event.target as HTMLElement).closest('button') && event.deltaY < 0)
          onPausedChange(true);
      }}
      onTouchMoveCapture={(event) => {
        const touch = event.touches[0];
        const previous = event.changedTouches[0];
        if (touch && previous && touch.clientY > previous.clientY) onPausedChange(true);
      }}
      onKeyDownCapture={(event) => {
        if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) onPausedChange(true);
      }}
      onPointerDownCapture={(event) => {
        const target = event.target as HTMLElement;
        const scroller = target.closest('[data-virtuoso-scroller]');
        if (scroller && event.clientX >= scroller.getBoundingClientRect().right - 20)
          onPausedChange(true);
      }}
    >
      <div className="absolute right-3 top-2 z-10 flex items-center gap-1.5">
        {promptIndices.length > 0 && (
          <div className="flex items-center rounded-md border border-line bg-canvas shadow-sm">
            <button
              type="button"
              title="Previous prompt turn ({)"
              aria-label="Previous prompt turn"
              onClick={() => jumpPrompt(-1)}
              className="flex h-6 items-center px-1.5 text-fg-muted hover:text-fg"
            >
              <ChevronUpIcon size={12} />
            </button>
            <span className="px-1 font-mono text-[10px] text-fg-subtle">
              {promptIndices.length} turns
            </span>
            <button
              type="button"
              title="Next prompt turn (})"
              aria-label="Next prompt turn"
              onClick={() => jumpPrompt(1)}
              className="flex h-6 items-center px-1.5 text-fg-muted hover:text-fg"
            >
              <ChevronDownIcon size={12} />
            </button>
          </div>
        )}
        <button
          type="button"
          aria-pressed={paused}
          onClick={() => onPausedChange(!paused)}
          className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-fg-muted shadow-sm hover:border-accent"
        >
          {paused ? 'Stream paused · Resume' : 'Pause stream'}
        </button>
      </div>

      {(paused || !atBottom) && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-4 right-4 z-10 flex items-center gap-1.5 rounded-full border border-accent/60 bg-canvas-subtle px-3 py-1.5 text-[11px] font-medium text-accent shadow-lg hover:bg-accent/15"
        >
          <ArrowDownIcon size={13} />
          Jump to latest
        </button>
      )}

      <Virtuoso
        ref={virtuoso}
        className="h-full"
        data={groups}
        initialTopMostItemIndex={groups.length - 1}
        atBottomThreshold={40}
        atBottomStateChange={setAtBottom}
        rangeChanged={(range) => {
          visibleRange.current = range;
        }}
        computeItemKey={(_index, group) => group.id}
        itemContent={(_index, group) => (
          <StreamGroupRow group={group} selectedEventId={selectedEventId} onSelect={onSelect} />
        )}
      />
    </div>
  );
}
