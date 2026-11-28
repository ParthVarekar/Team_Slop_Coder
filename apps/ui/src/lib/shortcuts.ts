import type { NotificationState, WorkspaceView } from './types.js';
import type { ListTab } from '../store/useStore.js';

export interface ShortcutDefinition {
  keys: string;
  description: string;
  category: 'Global' | 'Navigation (G then …)' | 'Lists & Inbox' | 'Activity Stream';
}

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  { keys: 'Cmd/Ctrl + K or /', description: 'Open command palette', category: 'Global' },
  { keys: 'Cmd/Ctrl + ,', description: 'Open admin & adapter settings', category: 'Global' },
  { keys: '?', description: 'Toggle keyboard shortcuts help', category: 'Global' },
  { keys: 'Esc', description: 'Close active overlay or cancel chord', category: 'Global' },
  { keys: 'G then I', description: 'Go to Inbox (team mode)', category: 'Navigation (G then …)' },
  { keys: 'G then S', description: 'Go to Sessions & Stream', category: 'Navigation (G then …)' },
  { keys: 'G then T', description: 'Go to Tasks & Stream', category: 'Navigation (G then …)' },
  { keys: 'G then C', description: 'Go to Changes & Diff', category: 'Navigation (G then …)' },
  { keys: 'G then V', description: 'Go to Validation & TIA', category: 'Navigation (G then …)' },
  {
    keys: 'G then Q',
    description: 'Go to Merge Queue & Health',
    category: 'Navigation (G then …)',
  },
  { keys: 'J / K', description: 'Next / previous item in active list', category: 'Lists & Inbox' },
  {
    keys: '1 / 2 / 3',
    description: 'Triage selected notification: Accept / Decline / Snooze',
    category: 'Lists & Inbox',
  },
  {
    keys: '{ / }',
    description: 'Jump to previous / next prompt turn',
    category: 'Activity Stream',
  },
  { keys: 'E', description: 'Expand / collapse focused stream group', category: 'Activity Stream' },
];

export const CHORD_TIMEOUT_MS = 1000;

export interface KeyEventLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  target?: EventTarget | null;
  preventDefault?: () => void;
}

export interface ShortcutContext {
  mode: 'local' | 'team';
  activeView: WorkspaceView;
  paletteOpen: boolean;
  settingsOpen: boolean;
  retentionOpen: boolean;
  adminOpen: boolean;
  shortcutHelpOpen: boolean;
  selectedNotificationId: string | null;
  setPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setRetentionOpen: (open: boolean) => void;
  setAdminOpen: (open: boolean) => void;
  setShortcutHelpOpen: (open: boolean) => void;
  setListTab: (tab: ListTab) => void;
  setActiveView: (view: WorkspaceView) => void;
  navigateList: (delta: 1 | -1) => void;
  triageNotification: (id: string, state: NotificationState) => Promise<void> | void;
  toggleFocusedGroup: () => void;
  jumpPromptTurn: (dir: -1 | 1) => void;
}

interface ElementLike {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

/**
 * Return true when keyboard focus is inside a form control, editable region,
 * or modal dialog so single-key shortcuts do not hijack typing or dialog controls.
 */
export function isTypingOrDialogTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as ElementLike;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function') {
    if (el.closest('[contenteditable="true"], [contenteditable=""], [role="dialog"], dialog')) {
      return true;
    }
  }
  return false;
}

export interface ShortcutHandlerState {
  pendingPrefix: 'g' | null;
  pendingAt: number;
}

/** Create initial chord state. */
export function createShortcutState(): ShortcutHandlerState {
  return { pendingPrefix: null, pendingAt: 0 };
}

function goDestination(
  key: string,
  ctx: ShortcutContext,
): { listTab?: ListTab; activeView: WorkspaceView } | null {
  switch (key) {
    case 'i':
      return ctx.mode === 'team' ? { listTab: 'inbox', activeView: 'stream' } : null;
    case 's':
      return { listTab: 'sessions', activeView: 'stream' };
    case 't':
      return { listTab: 'tasks', activeView: 'stream' };
    case 'c':
      return { activeView: 'changes' };
    case 'v':
      return { activeView: 'validation' };
    case 'q':
      return { activeView: 'merge' };
    default:
      return null;
  }
}

/**
 * Handle a global keydown event against the Weft keyboard map.
 * Returns true if the shortcut was handled.
 */
export function dispatchShortcut(
  event: KeyEventLike,
  ctx: ShortcutContext,
  state: ShortcutHandlerState,
  now: number = Date.now(),
): boolean {
  const lower = event.key.toLowerCase();
  const hasMod = Boolean(event.metaKey || event.ctrlKey);

  if (hasMod && !event.altKey && lower === 'k') {
    event.preventDefault?.();
    state.pendingPrefix = null;
    ctx.setPaletteOpen(!ctx.paletteOpen);
    return true;
  }

  if (hasMod && !event.altKey && event.key === ',') {
    event.preventDefault?.();
    state.pendingPrefix = null;
    ctx.setAdminOpen(!ctx.adminOpen);
    return true;
  }

  if (event.key === 'Escape') {
    state.pendingPrefix = null;
    if (ctx.shortcutHelpOpen) {
      ctx.setShortcutHelpOpen(false);
      return true;
    }
    if (ctx.adminOpen) {
      ctx.setAdminOpen(false);
      return true;
    }
    if (ctx.settingsOpen) {
      ctx.setSettingsOpen(false);
      return true;
    }
    if (ctx.retentionOpen) {
      ctx.setRetentionOpen(false);
      return true;
    }
    if (ctx.paletteOpen) {
      ctx.setPaletteOpen(false);
      return true;
    }
    return false;
  }

  const anyModal =
    ctx.paletteOpen ||
    ctx.settingsOpen ||
    ctx.retentionOpen ||
    ctx.adminOpen ||
    ctx.shortcutHelpOpen;

  if (hasMod || event.altKey || anyModal || isTypingOrDialogTarget(event.target)) {
    state.pendingPrefix = null;
    return false;
  }

  if (state.pendingPrefix === 'g') {
    const withinWindow = now - state.pendingAt <= CHORD_TIMEOUT_MS;
    state.pendingPrefix = null;
    if (withinWindow) {
      const dest = goDestination(lower, ctx);
      if (dest) {
        event.preventDefault?.();
        if (dest.listTab) ctx.setListTab(dest.listTab);
        ctx.setActiveView(dest.activeView);
        return true;
      }
    }
  }

  if (event.key === '?') {
    event.preventDefault?.();
    ctx.setShortcutHelpOpen(!ctx.shortcutHelpOpen);
    return true;
  }

  if (event.key === '/') {
    event.preventDefault?.();
    ctx.setPaletteOpen(true);
    return true;
  }

  if (lower === 'g' && !event.shiftKey) {
    state.pendingPrefix = 'g';
    state.pendingAt = now;
    return true;
  }

  if (lower === 'j' && !event.shiftKey) {
    event.preventDefault?.();
    ctx.navigateList(1);
    return true;
  }

  if (lower === 'k' && !event.shiftKey) {
    event.preventDefault?.();
    ctx.navigateList(-1);
    return true;
  }

  if (
    (event.key === '1' || event.key === '2' || event.key === '3') &&
    ctx.mode === 'team' &&
    ctx.selectedNotificationId
  ) {
    event.preventDefault?.();
    const targetState: NotificationState = event.key === '3' ? 'saved' : 'done';
    void ctx.triageNotification(ctx.selectedNotificationId, targetState);
    return true;
  }

  if (lower === 'e' && !event.shiftKey && ctx.activeView === 'stream') {
    event.preventDefault?.();
    ctx.toggleFocusedGroup();
    return true;
  }

  if ((event.key === '{' || event.key === '}') && ctx.activeView === 'stream') {
    event.preventDefault?.();
    ctx.jumpPromptTurn(event.key === '{' ? -1 : 1);
    return true;
  }

  return false;
}
