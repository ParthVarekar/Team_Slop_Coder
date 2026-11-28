import { lazy, Suspense, useEffect, useRef } from 'react';
import { useStore } from './store/useStore.js';
import { createShortcutState, dispatchShortcut } from './lib/shortcuts.js';
import type { WorkspaceView } from './lib/types.js';
import { ScopeRail } from './components/ScopeRail.js';
import { ListPane } from './components/ListPane.js';
import { StreamWorkspace } from './components/StreamWorkspace.js';
import { Inspector } from './components/Inspector.js';

const CommandPalette = lazy(() =>
  import('./components/CommandPalette.js').then((m) => ({ default: m.CommandPalette })),
);
const ConnectionSettings = lazy(() =>
  import('./components/ConnectionSettings.js').then((m) => ({ default: m.ConnectionSettings })),
);
const RetentionSettings = lazy(() =>
  import('./components/RetentionSettings.js').then((m) => ({ default: m.RetentionSettings })),
);
const ShortcutHelp = lazy(() =>
  import('./components/ShortcutHelp.js').then((m) => ({ default: m.ShortcutHelp })),
);
const ChangesView = lazy(() =>
  import('./components/ChangesView.js').then((m) => ({ default: m.ChangesView })),
);
const ConflictsView = lazy(() =>
  import('./components/ConflictsView.js').then((m) => ({ default: m.ConflictsView })),
);
const ValidationView = lazy(() =>
  import('./components/ValidationView.js').then((m) => ({ default: m.ValidationView })),
);
const MergeHealthView = lazy(() =>
  import('./components/MergeHealthView.js').then((m) => ({ default: m.MergeHealthView })),
);
const AdminSettings = lazy(() =>
  import('./components/AdminSettings.js').then((m) => ({ default: m.AdminSettings })),
);

const VIEW_TABS: { view: WorkspaceView; label: string }[] = [
  { view: 'stream', label: 'Stream' },
  { view: 'changes', label: 'Changes' },
  { view: 'conflicts', label: 'Conflicts' },
  { view: 'validation', label: 'Validation' },
  { view: 'merge', label: 'Merge & Health' },
];

export function App() {
  const init = useStore((s) => s.init);
  const ready = useStore((s) => s.ready);
  const error = useStore((s) => s.error);
  const mode = useStore((s) => s.mode);
  const activeView = useStore((s) => s.activeView);
  const setActiveView = useStore((s) => s.setActiveView);
  const connectLocal = useStore((s) => s.connectLocal);
  const paletteOpen = useStore((s) => s.paletteOpen);
  const setPaletteOpen = useStore((s) => s.setPaletteOpen);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const retentionOpen = useStore((s) => s.retentionOpen);
  const setRetentionOpen = useStore((s) => s.setRetentionOpen);
  const adminOpen = useStore((s) => s.adminOpen);
  const setAdminOpen = useStore((s) => s.setAdminOpen);
  const shortcutHelpOpen = useStore((s) => s.shortcutHelpOpen);
  const setShortcutHelpOpen = useStore((s) => s.setShortcutHelpOpen);
  const shortcutState = useRef(createShortcutState());

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      dispatchShortcut(e, s, shortcutState.current);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const team = mode === 'team';

  return (
    <>
      {settingsOpen && (
        <Suspense fallback={null}>
          <ConnectionSettings onDone={() => setSettingsOpen(false)} />
        </Suspense>
      )}

      {retentionOpen && (
        <Suspense fallback={null}>
          <RetentionSettings onDone={() => setRetentionOpen(false)} />
        </Suspense>
      )}

      {adminOpen && (
        <Suspense fallback={null}>
          <AdminSettings onDone={() => setAdminOpen(false)} />
        </Suspense>
      )}

      {shortcutHelpOpen && (
        <Suspense fallback={null}>
          <ShortcutHelp onDone={() => setShortcutHelpOpen(false)} />
        </Suspense>
      )}

      {!ready ? (
        <div className="flex h-full items-center justify-center bg-canvas">
          {error ? (
            <div className="max-w-md rounded-lg border border-danger/40 bg-canvas-subtle p-6 text-center">
              <div className="mb-2 text-sm font-semibold text-danger">
                {team ? 'Team server unreachable' : 'Daemon unreachable'}
              </div>
              <p className="mb-4 text-fg-muted">{error}</p>
              {team ? (
                <p className="mb-4 text-xs text-fg-subtle">
                  Check the server URL, project ID and API token, or switch to the local daemon.
                </p>
              ) : (
                <p className="mb-4 text-xs text-fg-subtle">
                  Start the local daemon (<code className="font-mono text-fg">weft start</code>) and
                  reload. The UI connects to{' '}
                  <code className="font-mono text-fg">127.0.0.1:7421</code>.
                </p>
              )}
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="rounded-md border border-line bg-canvas px-3 py-1.5 text-fg hover:border-accent"
                >
                  Connection settings
                </button>
                {team ? (
                  <button
                    type="button"
                    onClick={() => void connectLocal()}
                    className="rounded-md border border-line bg-canvas px-3 py-1.5 text-fg hover:border-accent"
                  >
                    Use local mode
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="rounded-md border border-line bg-canvas px-3 py-1.5 text-fg hover:border-accent"
                  >
                    Retry
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3 text-fg-muted">
              <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
              {team ? 'Connecting to team server…' : 'Connecting to local daemon…'}
            </div>
          )}
        </div>
      ) : (
        <div className="flex h-full overflow-hidden bg-canvas text-fg">
          <ScopeRail />
          <ListPane />
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line bg-canvas-inset/60 px-3">
              {VIEW_TABS.map(({ view, label }) => {
                const active = activeView === view;
                return (
                  <button
                    key={view}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActiveView(view)}
                    className={`rounded px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                      active
                        ? 'bg-canvas-subtle text-accent'
                        : 'text-fg-subtle hover:bg-canvas-subtle/60 hover:text-fg'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setAdminOpen(true)}
                className="ml-auto rounded px-2 py-0.5 text-[10px] text-fg-subtle hover:bg-canvas-subtle hover:text-fg"
              >
                Adapters &amp; Webhooks
              </button>
            </div>
            <div className="flex min-h-0 min-w-0 flex-1">
              {activeView === 'stream' && <StreamWorkspace />}
              {activeView !== 'stream' && (
                <Suspense
                  fallback={
                    <main className="flex min-w-0 flex-1 items-center justify-center bg-canvas text-xs text-fg-muted">
                      Loading panel…
                    </main>
                  }
                >
                  {activeView === 'changes' && <ChangesView />}
                  {activeView === 'conflicts' && <ConflictsView />}
                  {activeView === 'validation' && <ValidationView />}
                  {activeView === 'merge' && <MergeHealthView />}
                </Suspense>
              )}
            </div>
          </div>
          <Inspector />
          {paletteOpen && (
            <Suspense fallback={null}>
              <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
            </Suspense>
          )}
        </div>
      )}
    </>
  );
}
