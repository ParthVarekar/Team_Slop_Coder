import { describe, expect, it, vi } from 'vitest';
import {
  CHORD_TIMEOUT_MS,
  createShortcutState,
  dispatchShortcut,
  isTypingOrDialogTarget,
  type ShortcutContext,
} from './shortcuts.js';

function makeContext(overrides: Partial<ShortcutContext> = {}): ShortcutContext {
  return {
    mode: 'team',
    activeView: 'stream',
    paletteOpen: false,
    settingsOpen: false,
    retentionOpen: false,
    adminOpen: false,
    shortcutHelpOpen: false,
    selectedNotificationId: null,
    setPaletteOpen: vi.fn(),
    setSettingsOpen: vi.fn(),
    setRetentionOpen: vi.fn(),
    setAdminOpen: vi.fn(),
    setShortcutHelpOpen: vi.fn(),
    setListTab: vi.fn(),
    setActiveView: vi.fn(),
    navigateList: vi.fn(),
    triageNotification: vi.fn(),
    toggleFocusedGroup: vi.fn(),
    jumpPromptTurn: vi.fn(),
    ...overrides,
  };
}

describe('isTypingOrDialogTarget', () => {
  it('identifies input, textarea, select, contenteditable, and dialogs', () => {
    expect(isTypingOrDialogTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(isTypingOrDialogTarget({ tagName: 'textarea' } as unknown as EventTarget)).toBe(true);
    expect(isTypingOrDialogTarget({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true);
    expect(
      isTypingOrDialogTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isTypingOrDialogTarget({
        tagName: 'BUTTON',
        closest: (sel: string) => (sel.includes('[role="dialog"]') ? {} : null),
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isTypingOrDialogTarget({
        tagName: 'BUTTON',
        closest: () => null,
      } as unknown as EventTarget),
    ).toBe(false);
  });
});

describe('dispatchShortcut', () => {
  it('opens command palette on Cmd/Ctrl+K or /', () => {
    const ctx = makeContext();
    const state = createShortcutState();
    expect(dispatchShortcut({ key: 'k', ctrlKey: true }, ctx, state)).toBe(true);
    expect(ctx.setPaletteOpen).toHaveBeenCalledWith(true);

    const ctx2 = makeContext();
    expect(dispatchShortcut({ key: '/' }, ctx2, state)).toBe(true);
    expect(ctx2.setPaletteOpen).toHaveBeenCalledWith(true);
  });

  it('opens admin settings on Cmd/Ctrl+,', () => {
    const ctx = makeContext();
    const state = createShortcutState();
    expect(dispatchShortcut({ key: ',', metaKey: true }, ctx, state)).toBe(true);
    expect(ctx.setAdminOpen).toHaveBeenCalledWith(true);
  });

  it('navigates views on G then I/S/T/C/V/Q within chord timeout', () => {
    const state = createShortcutState();
    const cases: [string, string | undefined, string][] = [
      ['i', 'inbox', 'stream'],
      ['s', 'sessions', 'stream'],
      ['t', 'tasks', 'stream'],
      ['c', undefined, 'changes'],
      ['v', undefined, 'validation'],
      ['q', undefined, 'merge'],
    ];

    for (const [second, expectedTab, expectedView] of cases) {
      const ctx = makeContext();
      expect(dispatchShortcut({ key: 'g' }, ctx, state, 1000)).toBe(true);
      expect(dispatchShortcut({ key: second }, ctx, state, 1200)).toBe(true);
      if (expectedTab) expect(ctx.setListTab).toHaveBeenCalledWith(expectedTab);
      expect(ctx.setActiveView).toHaveBeenCalledWith(expectedView);
    }

    const expiredCtx = makeContext();
    dispatchShortcut({ key: 'g' }, expiredCtx, state, 1000);
    expect(dispatchShortcut({ key: 'c' }, expiredCtx, state, 1000 + CHORD_TIMEOUT_MS + 1)).toBe(
      false,
    );
    expect(expiredCtx.setActiveView).not.toHaveBeenCalled();
  });

  it('ignores G then I in local mode', () => {
    const ctx = makeContext({ mode: 'local' });
    const state = createShortcutState();
    dispatchShortcut({ key: 'g' }, ctx, state, 100);
    expect(dispatchShortcut({ key: 'i' }, ctx, state, 200)).toBe(false);
    expect(ctx.setListTab).not.toHaveBeenCalled();
  });

  it('navigates active list with J and K', () => {
    const ctx = makeContext();
    const state = createShortcutState();
    expect(dispatchShortcut({ key: 'j' }, ctx, state)).toBe(true);
    expect(ctx.navigateList).toHaveBeenCalledWith(1);
    expect(dispatchShortcut({ key: 'k' }, ctx, state)).toBe(true);
    expect(ctx.navigateList).toHaveBeenCalledWith(-1);
  });

  it('triages selected notification on 1/2/3 in team mode', () => {
    const ctx = makeContext({ selectedNotificationId: 'notif_1' });
    const state = createShortcutState();
    expect(dispatchShortcut({ key: '1' }, ctx, state)).toBe(true);
    expect(ctx.triageNotification).toHaveBeenCalledWith('notif_1', 'done');
    expect(dispatchShortcut({ key: '2' }, ctx, state)).toBe(true);
    expect(ctx.triageNotification).toHaveBeenCalledWith('notif_1', 'done');
    expect(dispatchShortcut({ key: '3' }, ctx, state)).toBe(true);
    expect(ctx.triageNotification).toHaveBeenCalledWith('notif_1', 'saved');

    const noSel = makeContext({ selectedNotificationId: null });
    expect(dispatchShortcut({ key: '1' }, noSel, state)).toBe(false);
  });

  it('toggles stream group on E and jumps prompt turns on { / }', () => {
    const ctx = makeContext({ activeView: 'stream' });
    const state = createShortcutState();
    expect(dispatchShortcut({ key: 'e' }, ctx, state)).toBe(true);
    expect(ctx.toggleFocusedGroup).toHaveBeenCalledTimes(1);
    expect(dispatchShortcut({ key: '{', shiftKey: true }, ctx, state)).toBe(true);
    expect(ctx.jumpPromptTurn).toHaveBeenCalledWith(-1);
    expect(dispatchShortcut({ key: '}', shiftKey: true }, ctx, state)).toBe(true);
    expect(ctx.jumpPromptTurn).toHaveBeenCalledWith(1);
  });

  it('toggles shortcut help on ? and ignores single keys inside input/select/dialog', () => {
    const ctx = makeContext();
    const state = createShortcutState();
    expect(dispatchShortcut({ key: '?', shiftKey: true }, ctx, state)).toBe(true);
    expect(ctx.setShortcutHelpOpen).toHaveBeenCalledWith(true);

    const inputTarget = { tagName: 'INPUT' } as unknown as EventTarget;
    expect(dispatchShortcut({ key: 'j', target: inputTarget }, ctx, state)).toBe(false);
    expect(dispatchShortcut({ key: '/', target: inputTarget }, ctx, state)).toBe(false);
    expect(dispatchShortcut({ key: '?', target: inputTarget }, ctx, state)).toBe(false);

    const modalCtx = makeContext({ adminOpen: true });
    expect(dispatchShortcut({ key: 'j' }, modalCtx, state)).toBe(false);
    expect(dispatchShortcut({ key: 'Escape' }, modalCtx, state)).toBe(true);
    expect(modalCtx.setAdminOpen).toHaveBeenCalledWith(false);
  });
});
