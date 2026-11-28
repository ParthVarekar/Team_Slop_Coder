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

// Note: ChangesView, ConflictsView, ValidationView, MergeHealthView, and AdminSettings
// live on the @ui-panels branch and will be wired via React.lazy upon merge.
function PanelPlaceholder({ title }: { title: string }) {
  return (
    <main className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 bg-canvas p-6 text-center">
      <h1 className="text-sm font-semibold text-fg">{title}</h1>
      <p className="max-w-sm text-xs text-fg-muted">
        This panel renders the {title.toLowerCase()} workspace once the panel module is merged.
      </p>
    </main>
  );
}

function AdminSettingsFallback({ onDone }: { onDone: () => void }) {
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const setRetentionOpen = useStore((s) => s.setRetentionOpen);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={onDone}
      role="presentation"
    >
      <div
        className="w-[min(440px,92vw)] rounded-xl border border-line bg-canvas-subtle p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Admin settings"
      >
        <h2 className="text-sm font-semibold text-fg">Adapters &amp; Webhooks Admin</h2>
        <p className="mt-1 text-xs text-fg-muted">
          Adapter capability manifests and webhook management integrate with the AdminSettings panel.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              onDone();
              setSettingsOpen(true);
            }}
            className="rounded border border-line bg-canvas px-3 py-1.5 text-xs text-fg hover:border-accent"
          >
            Connection settings
          </button>
          <button
            type="button"
            onClick={() => {
              onDone();
              setRetentionOpen(true);
            }}
            className="rounded border border-line bg-canvas px-3 py-1.5 text-xs text-fg hover:border-accent"
          >
            Retention and compaction
          </button>
          <button
            type="button"
            onClick={onDone}
            className="ml-auto rounded bg-accent-emphasis px-3 py-1.5 text-xs font-medium text-white hover:bg-accent"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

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

      {adminOpen && <AdminSettingsFallback onDone={() => setAdminOpen(false)} />}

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
                  Start the local daemon (<code className="font-mono text-fg">weft start</code>)
                  and reload. The UI connects to{' '}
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
              {activeView === 'changes' && <PanelPlaceholder title="Changes" />}
              {activeView === 'conflicts' && <PanelPlaceholder title="Conflicts" />}
              {activeView === 'validation' && <PanelPlaceholder title="Validation" />}
              {activeView === 'merge' && <PanelPlaceholder title="Merge & Health" />}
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
