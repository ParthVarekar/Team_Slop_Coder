import { SHORTCUT_DEFINITIONS, type ShortcutDefinition } from '../lib/shortcuts.js';
import { CloseIcon } from './icons.js';

const CATEGORIES: ShortcutDefinition['category'][] = [
  'Global',
  'Navigation (G then …)',
  'Lists & Inbox',
  'Activity Stream',
];

/** Modal overlay listing all keyboard shortcuts. */
export function ShortcutHelp({ onDone }: { onDone: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-[10vh] backdrop-blur-[2px]"
      onClick={onDone}
      role="presentation"
    >
      <div
        className="max-h-[80vh] w-[min(540px,92vw)] overflow-auto rounded-xl border border-line bg-canvas-subtle shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
      >
        <header className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            aria-label="Close keyboard shortcuts"
            onClick={onDone}
            className="flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-canvas-inset hover:text-fg"
          >
            <CloseIcon size={13} />
          </button>
        </header>

        <div className="grid gap-4 p-4 sm:grid-cols-2">
          {CATEGORIES.map((category) => {
            const items = SHORTCUT_DEFINITIONS.filter((d) => d.category === category);
            return (
              <section key={category} className="rounded-lg border border-line-muted bg-canvas p-3">
                <h3 className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-fg-subtle">
                  {category}
                </h3>
                <dl className="flex flex-col gap-2">
                  {items.map((item) => (
                    <div
                      key={item.keys}
                      className="flex items-center justify-between gap-2 text-xs"
                    >
                      <dt className="text-fg-muted">{item.description}</dt>
                      <dd className="shrink-0 rounded border border-line bg-canvas-inset px-1.5 py-0.5 font-mono text-[10px] text-fg">
                        {item.keys}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
