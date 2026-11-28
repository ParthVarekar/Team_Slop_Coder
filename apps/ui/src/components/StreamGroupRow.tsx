import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { StreamGroup } from '../lib/group.js';
import { categoryColor, categoryLabel, formatClock } from '../lib/format.js';
import { actorLabel } from '../lib/types.js';
import { useStore } from '../store/useStore.js';
import { ChevronIcon } from './icons.js';
import { EventRow } from './EventRow.js';

interface StreamGroupRowProps {
  group: StreamGroup;
  selectedEventId?: string | null | undefined;
  onSelect: (id: string) => void;
}

function StreamGroupRowInner({ group, selectedEventId, onSelect }: StreamGroupRowProps) {
  const [expanded, setExpanded] = useState(false);
  const setFocusedGroupId = useStore((s) => s.setFocusedGroupId);
  const focused = useStore((s) => s.focusedGroupId === group.id);
  const toggleTick = useStore((s) =>
    s.groupToggleSignal?.groupId === group.id ? s.groupToggleSignal.tick : 0,
  );
  const scopedSelectedId = useStore((s) =>
    s.selectedEventId && group.events.some((e) => e.event_id === s.selectedEventId)
      ? s.selectedEventId
      : null,
  );
  const activeSelectedId = selectedEventId !== undefined ? selectedEventId : scopedSelectedId;
  const lastToggleRef = useRef(toggleTick);

  useEffect(() => {
    if (toggleTick > 0 && toggleTick !== lastToggleRef.current) {
      lastToggleRef.current = toggleTick;
      if (group.events.length > 1) setExpanded((v) => !v);
    }
  }, [toggleTick, group.events.length]);

  const single = group.events.length === 1;
  const first = group.events[0];
  const color = categoryColor(group.category);

  const selectAndFocus = useCallback(
    (id: string) => {
      setFocusedGroupId(group.id);
      onSelect(id);
    },
    [setFocusedGroupId, group.id, onSelect],
  );

  if (single && first) {
    return (
      <div
        className={`border-l-2 ${focused ? 'ring-1 ring-inset ring-accent/40' : ''}`}
        style={{ borderColor: color }}
      >
        <EventRow
          event={first}
          selected={activeSelectedId === first.event_id}
          onSelect={selectAndFocus}
        />
      </div>
    );
  }

  const containsSelected = group.events.some((e) => e.event_id === activeSelectedId);

  return (
    <div
      className={`border-l-2 ${focused ? 'ring-1 ring-inset ring-accent/40' : ''}`}
      style={{ borderColor: color }}
    >
      <button
        type="button"
        onClick={() => {
          setFocusedGroupId(group.id);
          setExpanded((v) => !v);
        }}
        className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left transition-colors ${
          containsSelected ? 'bg-accent/10' : 'hover:bg-canvas-subtle/70'
        }`}
      >
        <ChevronIcon
          size={12}
          className={`shrink-0 text-fg-subtle transition-transform ${expanded ? 'rotate-90' : ''}`}
        />
        <span className="w-[68px] shrink-0 font-mono text-[10px] tabular-nums text-fg-subtle">
          {formatClock(group.startTs)}
        </span>
        <span
          className="shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide"
          style={{ color, backgroundColor: '#ffffff0d' }}
        >
          {categoryLabel(group.category)}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-fg">{group.label}</span>
        <span className="shrink-0 rounded-full bg-canvas-inset px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
          {group.events.length}
        </span>
        {first && (
          <span className="shrink-0 text-[9px] uppercase tracking-wide text-fg-subtle">
            {actorLabel(first.actor)}
          </span>
        )}
      </button>
      {expanded && (
        <div className="border-t border-line-muted bg-canvas-inset/40">
          {group.events.map((e) => (
            <EventRow
              key={e.event_id}
              event={e}
              selected={activeSelectedId === e.event_id}
              onSelect={selectAndFocus}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Memoized stream group row isolated per group id/length/selection. */
export const StreamGroupRow = memo(
  StreamGroupRowInner,
  (prev, next) =>
    prev.group.id === next.group.id &&
    prev.group.events.length === next.group.events.length &&
    prev.group.endTs === next.group.endTs &&
    prev.selectedEventId === next.selectedEventId &&
    prev.onSelect === next.onSelect,
);
