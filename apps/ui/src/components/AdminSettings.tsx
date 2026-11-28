import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client.js';
import { teamClient } from '../api/team.js';
import { useStore } from '../store/useStore.js';
import { formatClock, shortId } from '../lib/format.js';
import type {
  AdapterManifest,
  WebhookDeliveryAttemptInfo,
  WebhookDeliveryInfo,
  WebhookInfo,
} from '../lib/types.js';
import { CloseIcon, RefreshIcon, SettingsIcon } from './icons.js';

export type AdminTab = 'adapters' | 'webhooks' | 'overview';

export type {
  AdapterManifest,
  WebhookDeliveryAttemptInfo,
  WebhookDeliveryInfo,
  WebhookInfo,
} from '../lib/types.js';

/**
 * Explains adapter PreToolUse hard-block enforcement vs fail-open downgrade
 * limits so operators never assume an advisory adapter enforces hard locks.
 */
export function adapterEnforcementSummary(manifest: AdapterManifest): {
  label: string;
  className: string;
  detail: string;
} {
  if (manifest.enforcement.hardBlock) {
    return {
      label: 'Hard-block enforced',
      className: 'border-success/40 bg-success/10 text-success',
      detail: 'Synchronous PreToolUse can deny edits on hard-reserved files.',
    };
  }
  if (manifest.enforcement.preToolUse) {
    return {
      label: 'Fail-open advisory',
      className: 'border-attention/40 bg-attention/10 text-attention',
      detail:
        'Participates in PreToolUse, but hard reservations auto-downgrade to labeled soft warnings.',
    };
  }
  return {
    label: 'Observe-only',
    className: 'border-line bg-canvas-inset text-fg-muted',
    detail: 'No PreToolUse blocking boundary; emits post-hoc telemetry only.',
  };
}

/** Returns badge styling for adapter telemetry fidelity (`high`/`medium`/`low`). */
export function fidelityBadgeClass(fidelity: AdapterManifest['fidelity']): string {
  switch (fidelity) {
    case 'high':
      return 'border-success/40 bg-success/10 text-success';
    case 'medium':
      return 'border-attention/40 bg-attention/10 text-attention';
    case 'low':
      return 'border-danger/40 bg-danger/10 text-danger';
  }
}

/** Parses comma- or whitespace-separated notification kinds into a deduplicated list. */
export function parseWebhookKindsInput(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(/[\s,]+/)) {
    const trimmed = part.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

/** Validates a webhook endpoint URL before submitting to the server. */
export function validateWebhookEndpoint(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Webhook endpoint URL is required.';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return 'Endpoint must use http:// or https://.';
    }
    return null;
  } catch {
    return 'Enter a valid webhook URL.';
  }
}

/**
 * Settings & Admin drawer/modal with tabs for Adapter capability manifests,
 * Team Webhooks (with one-time signing secret display, rotate, deliveries, revoke),
 * and Connection & Retention shortcuts.
 */
export function AdminSettings({
  onDone,
  initialTab = 'adapters',
}: {
  onDone: () => void;
  initialTab?: AdminTab;
}) {
  const mode = useStore((s) => s.mode);
  const connection = useStore((s) => s.connection);
  const bootstrap = useStore((s) => s.bootstrap);
  const status = useStore((s) => s.status);
  const events = useStore((s) => s.events);
  const storeAdapters = useStore((s) => s.adapters);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const setRetentionOpen = useStore((s) => s.setRetentionOpen);

  const [tab, setTab] = useState<AdminTab>(initialTab);
  const [adapters, setAdapters] = useState<AdapterManifest[]>(() => storeAdapters ?? []);
  const [adaptersError, setAdaptersError] = useState<string | null>(null);
  const [expandedAdapter, setExpandedAdapter] = useState<string | null>(null);

  const [webhooks, setWebhooks] = useState<WebhookInfo[]>([]);
  const [webhooksLoading, setWebhooksLoading] = useState(false);
  const [webhooksError, setWebhooksError] = useState<string | null>(null);
  const [endpointInput, setEndpointInput] = useState('');
  const [kindsInput, setKindsInput] = useState('');
  const [enabledInput, setEnabledInput] = useState(true);
  const [oneTimeSecret, setOneTimeSecret] = useState<{
    webhookId: string;
    secret: string;
    reason: 'created' | 'rotated';
  } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [editingKindsId, setEditingKindsId] = useState<string | null>(null);
  const [editingKindsText, setEditingKindsText] = useState('');
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const [deliveriesWebhookId, setDeliveriesWebhookId] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryInfo[]>([]);
  const [selectedDeliveryId, setSelectedDeliveryId] = useState<string | null>(null);
  const [attempts, setAttempts] = useState<WebhookDeliveryAttemptInfo[]>([]);

  const loadAdapters = useCallback(async () => {
    setAdaptersError(null);
    try {
      const data = await api.adapters();
      setAdapters(data.adapters ?? []);
    } catch (err) {
      setAdaptersError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const loadWebhooks = useCallback(async () => {
    if (mode !== 'team' || !connection) return;
    setWebhooksLoading(true);
    setWebhooksError(null);
    try {
      const data = await teamClient(connection).webhooks(200);
      setWebhooks(data.webhooks ?? []);
    } catch (err) {
      setWebhooksError(err instanceof Error ? err.message : String(err));
    } finally {
      setWebhooksLoading(false);
    }
  }, [mode, connection]);

  useEffect(() => {
    if (tab === 'adapters') void loadAdapters();
    else if (tab === 'webhooks') void loadWebhooks();
  }, [tab, loadAdapters, loadWebhooks]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDone();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDone]);

  const createWebhook = async (e: FormEvent) => {
    e.preventDefault();
    if (!connection) return;
    const validationErr = validateWebhookEndpoint(endpointInput);
    if (validationErr) {
      setWebhooksError(validationErr);
      return;
    }
    setWebhooksError(null);
    try {
      const data = await teamClient(connection).createWebhook({
        endpoint: endpointInput.trim(),
        kinds: parseWebhookKindsInput(kindsInput),
        enabled: enabledInput,
      });
      setOneTimeSecret({
        webhookId: data.webhook.id,
        secret: data.signing_secret,
        reason: 'created',
      });
      setCopiedSecret(false);
      setEndpointInput('');
      setKindsInput('');
      await loadWebhooks();
    } catch (err) {
      setWebhooksError(err instanceof Error ? err.message : String(err));
    }
  };

  const patchWebhook = async (id: string, patch: { enabled?: boolean; kinds?: string[] }) => {
    if (!connection) return;
    setWebhooksError(null);
    try {
      await teamClient(connection).updateWebhook(id, patch);
      setEditingKindsId(null);
      await loadWebhooks();
    } catch (err) {
      setWebhooksError(err instanceof Error ? err.message : String(err));
    }
  };

  const rotateSecret = async (id: string) => {
    if (!connection) return;
    setWebhooksError(null);
    try {
      const data = await teamClient(connection).rotateWebhook(id);
      setOneTimeSecret({
        webhookId: data.webhook.id,
        secret: data.signing_secret,
        reason: 'rotated',
      });
      setCopiedSecret(false);
      await loadWebhooks();
    } catch (err) {
      setWebhooksError(err instanceof Error ? err.message : String(err));
    }
  };

  const revokeWebhook = async (id: string) => {
    if (!connection) return;
    setWebhooksError(null);
    try {
      await teamClient(connection).revokeWebhook(id);
      setConfirmRevokeId(null);
      await loadWebhooks();
    } catch (err) {
      setWebhooksError(err instanceof Error ? err.message : String(err));
    }
  };

  const inspectDeliveries = async (webhookId: string) => {
    if (!connection) return;
    setDeliveriesWebhookId(webhookId);
    setSelectedDeliveryId(null);
    setAttempts([]);
    try {
      const data = await teamClient(connection).webhookDeliveries(webhookId, 50);
      setDeliveries(data.deliveries ?? []);
    } catch (err) {
      setWebhooksError(err instanceof Error ? err.message : String(err));
    }
  };

  const inspectAttempts = async (deliveryId: string) => {
    if (!connection) return;
    setSelectedDeliveryId(deliveryId);
    try {
      const data = await teamClient(connection).webhookDelivery(deliveryId);
      setAttempts(data.attempts ?? []);
    } catch (err) {
      setWebhooksError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={onDone}
      role="presentation"
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-line bg-canvas-subtle shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Settings and Administration"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-line px-5 py-3.5">
          <SettingsIcon size={15} className="text-fg-subtle" />
          <h1 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
            Settings &amp; Administration
          </h1>
          <nav className="ml-4 flex items-center gap-1" aria-label="Admin sections">
            {(
              [
                ['adapters', 'Adapters'],
                ['webhooks', 'Webhooks'],
                ['overview', 'Connection & Retention'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-current={tab === key ? 'page' : undefined}
                onClick={() => setTab(key)}
                className={`rounded px-2.5 py-1 text-xs transition-colors ${
                  tab === key
                    ? 'bg-accent/15 font-medium text-accent'
                    : 'text-fg-muted hover:bg-canvas hover:text-fg'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
          <button
            type="button"
            aria-label="Close administration settings"
            onClick={onDone}
            className="ml-auto flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-canvas-inset hover:text-fg"
          >
            <CloseIcon size={13} />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {tab === 'adapters' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs text-fg-muted">
                  Capability manifests declare exact telemetry fidelity and PreToolUse enforcement
                  boundaries per agent provider.
                </p>
                <button
                  type="button"
                  onClick={() => void loadAdapters()}
                  className="flex items-center gap-1 rounded border border-line px-2 py-1 text-[11px] text-fg-muted hover:text-fg"
                >
                  <RefreshIcon size={12} /> Refresh
                </button>
              </div>
              {adaptersError && (
                <div
                  role="alert"
                  className="rounded border border-danger/40 bg-danger/10 p-3 text-xs text-danger"
                >
                  {adaptersError}
                  {mode === 'team' && ' (Adapter manifests are served by the local daemon.)'}
                </div>
              )}
              <div className="space-y-2">
                {adapters.map((m) => {
                  const key = `${m.provider}:${m.adapter}`;
                  const enf = adapterEnforcementSummary(m);
                  const open = expandedAdapter === key;
                  return (
                    <div key={key} className="rounded border border-line bg-canvas p-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-fg">{m.provider}</span>
                        <span className="rounded bg-canvas-subtle px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
                          {m.adapter} v{m.version}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] uppercase ${fidelityBadgeClass(m.fidelity)}`}
                        >
                          {m.fidelity} fidelity
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${enf.className}`}
                        >
                          {enf.label}
                        </span>
                        <span className="ml-auto font-mono text-[10px] text-fg-subtle">
                          transport: {m.transport.join(', ')}
                        </span>
                      </div>
                      <p className="mt-1.5 text-[11px] text-fg-muted">{enf.detail}</p>
                      <button
                        type="button"
                        onClick={() => setExpandedAdapter(open ? null : key)}
                        className="mt-2 font-mono text-[10px] text-accent hover:underline"
                      >
                        {open
                          ? 'Hide emitted event types'
                          : `Show ${m.emittedTypes.length} emitted event types`}
                      </button>
                      {open && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {m.emittedTypes.map((t) => (
                            <span
                              key={t}
                              className="rounded bg-canvas-inset px-1.5 py-0.5 font-mono text-[10px] text-fg-muted"
                            >
                              {t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'webhooks' && (
            <div className="space-y-4">
              {mode !== 'team' || !connection ? (
                <div className="rounded border border-line bg-canvas p-4 text-xs text-fg-muted">
                  <p>Webhooks are managed per project on the Team Server (project admin scope).</p>
                  <button
                    type="button"
                    onClick={() => {
                      onDone();
                      setSettingsOpen(true);
                    }}
                    className="mt-3 rounded border border-accent/50 px-3 py-1 text-xs text-accent hover:bg-accent/10"
                  >
                    Connect to Team Server…
                  </button>
                </div>
              ) : (
                <>
                  {oneTimeSecret && (
                    <div
                      role="status"
                      className="rounded-lg border border-attention/50 bg-attention/10 p-3.5 text-xs"
                    >
                      <div className="font-semibold text-attention">
                        One-time webhook signing secret ({oneTimeSecret.reason})
                      </div>
                      <p className="mt-1 text-[11px] text-fg-muted">
                        Copy this HMAC signing secret now for webhook{' '}
                        <code className="font-mono">{shortId(oneTimeSecret.webhookId)}</code>. It
                        will never be shown again.
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <code className="flex-1 break-all rounded border border-line bg-canvas-inset px-2.5 py-1.5 font-mono text-[11px] text-fg">
                          {oneTimeSecret.secret}
                        </code>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(oneTimeSecret.secret);
                            setCopiedSecret(true);
                          }}
                          className="rounded border border-line bg-canvas px-2.5 py-1 text-[11px] text-fg hover:border-accent"
                        >
                          {copiedSecret ? 'Copied' : 'Copy secret'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setOneTimeSecret(null)}
                          className="rounded px-2 py-1 text-[11px] text-fg-muted hover:text-fg"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}

                  {webhooksError && (
                    <div
                      role="alert"
                      className="rounded border border-danger/40 bg-danger/10 p-3 text-xs text-danger"
                    >
                      {webhooksError}
                    </div>
                  )}

                  <form
                    onSubmit={createWebhook}
                    className="flex flex-wrap items-end gap-2 rounded border border-line bg-canvas p-3"
                  >
                    <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[10px] uppercase text-fg-subtle">
                      Endpoint URL
                      <input
                        value={endpointInput}
                        onChange={(e) => setEndpointInput(e.target.value)}
                        placeholder="https://hooks.example.com/weft"
                        className="rounded border border-line bg-canvas-inset px-2 py-1.5 font-mono text-xs text-fg outline-none focus:border-accent"
                      />
                    </label>
                    <label className="flex w-52 flex-col gap-1 text-[10px] uppercase text-fg-subtle">
                      Kinds (optional, comma-sep)
                      <input
                        value={kindsInput}
                        onChange={(e) => setKindsInput(e.target.value)}
                        placeholder="approval, conflict, failure"
                        className="rounded border border-line bg-canvas-inset px-2 py-1.5 font-mono text-xs text-fg outline-none focus:border-accent"
                      />
                    </label>
                    <label className="flex items-center gap-1.5 pb-1.5 text-xs text-fg-muted">
                      <input
                        type="checkbox"
                        checked={enabledInput}
                        onChange={(e) => setEnabledInput(e.target.checked)}
                      />
                      Enabled
                    </label>
                    <button
                      type="submit"
                      className="rounded bg-accent-emphasis px-3 py-1.5 text-xs font-medium text-white hover:bg-accent"
                    >
                      Create webhook
                    </button>
                  </form>

                  <div className="space-y-2">
                    {webhooksLoading && webhooks.length === 0 ? (
                      <div className="py-4 text-center text-xs text-fg-subtle">
                        Loading webhooks…
                      </div>
                    ) : webhooks.length === 0 ? (
                      <div className="rounded border border-line-muted bg-canvas p-4 text-center text-xs text-fg-subtle">
                        No webhooks configured for this project.
                      </div>
                    ) : (
                      webhooks.map((w) => (
                        <div
                          key={w.id}
                          className="rounded border border-line bg-canvas p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-medium text-fg">{w.endpoint}</span>
                            <span className="rounded bg-canvas-inset px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
                              v{w.secret_version}
                            </span>
                            {w.revoked ? (
                              <span className="rounded bg-danger/15 px-1.5 py-0.5 text-[10px] uppercase text-danger">
                                Revoked
                              </span>
                            ) : (
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] uppercase ${
                                  w.enabled
                                    ? 'bg-success/15 text-success'
                                    : 'bg-canvas-inset text-fg-subtle'
                                }`}
                              >
                                {w.enabled ? 'Enabled' : 'Disabled'}
                              </span>
                            )}
                            <span className="ml-auto font-mono text-[10px] text-fg-subtle">
                              {shortId(w.id)}
                            </span>
                          </div>

                          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-fg-muted">
                            <span>
                              Kinds:{' '}
                              <span className="font-mono text-fg">
                                {w.kinds.length > 0 ? w.kinds.join(', ') : 'all notification kinds'}
                              </span>
                            </span>
                            {!w.revoked && (
                              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void patchWebhook(w.id, { enabled: !w.enabled })}
                                  className="rounded border border-line px-2 py-0.5 text-[11px] text-fg hover:border-accent"
                                >
                                  {w.enabled ? 'Disable' : 'Enable'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingKindsId(editingKindsId === w.id ? null : w.id);
                                    setEditingKindsText(w.kinds.join(', '));
                                  }}
                                  className="rounded border border-line px-2 py-0.5 text-[11px] text-fg hover:border-accent"
                                >
                                  Edit kinds
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void rotateSecret(w.id)}
                                  className="rounded border border-line px-2 py-0.5 text-[11px] text-attention hover:border-attention"
                                >
                                  Rotate secret
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void inspectDeliveries(w.id)}
                                  className="rounded border border-line px-2 py-0.5 text-[11px] text-fg hover:border-accent"
                                >
                                  Deliveries
                                </button>
                                {confirmRevokeId === w.id ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => void revokeWebhook(w.id)}
                                      className="rounded bg-danger px-2 py-0.5 text-[11px] font-semibold text-white"
                                    >
                                      Confirm revoke
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRevokeId(null)}
                                      className="px-1.5 py-0.5 text-[11px] text-fg-muted"
                                    >
                                      Cancel
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmRevokeId(w.id)}
                                    className="rounded border border-danger/40 px-2 py-0.5 text-[11px] text-danger hover:bg-danger/10"
                                  >
                                    Revoke
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {editingKindsId === w.id && (
                            <div className="mt-2 flex items-center gap-2">
                              <input
                                value={editingKindsText}
                                onChange={(e) => setEditingKindsText(e.target.value)}
                                placeholder="approval, conflict, failure (empty = all)"
                                className="flex-1 rounded border border-line bg-canvas-inset px-2 py-1 font-mono text-[11px] text-fg outline-none"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  void patchWebhook(w.id, {
                                    kinds: parseWebhookKindsInput(editingKindsText),
                                  })
                                }
                                className="rounded bg-accent-emphasis px-2.5 py-1 text-[11px] text-white"
                              >
                                Save kinds
                              </button>
                            </div>
                          )}

                          {deliveriesWebhookId === w.id && (
                            <div className="mt-3 rounded border border-line-muted bg-canvas-inset p-2.5">
                              <div className="flex items-center justify-between text-[10px] uppercase text-fg-subtle">
                                <span>Recent deliveries ({deliveries.length})</span>
                                <button
                                  type="button"
                                  onClick={() => setDeliveriesWebhookId(null)}
                                  className="text-fg-muted hover:text-fg"
                                >
                                  Close
                                </button>
                              </div>
                              {deliveries.length === 0 ? (
                                <div className="mt-1.5 text-[11px] text-fg-subtle">
                                  No deliveries recorded for this webhook.
                                </div>
                              ) : (
                                <ul className="mt-2 space-y-1">
                                  {deliveries.map((d) => (
                                    <li key={d.id}>
                                      <button
                                        type="button"
                                        onClick={() => void inspectAttempts(d.id)}
                                        className="flex w-full items-center gap-2 rounded px-2 py-1 text-left font-mono text-[11px] hover:bg-canvas-subtle"
                                      >
                                        <span
                                          className={
                                            d.state === 'delivered'
                                              ? 'text-success'
                                              : d.state === 'dead'
                                                ? 'text-danger'
                                                : 'text-attention'
                                          }
                                        >
                                          {d.state}
                                        </span>
                                        <span className="text-fg">{d.kind}</span>
                                        <span className="text-fg-muted">
                                          attempts: {d.attempt_count}
                                        </span>
                                        {d.last_http_status !== null && (
                                          <span className="text-fg-subtle">
                                            HTTP {d.last_http_status}
                                          </span>
                                        )}
                                        <span className="ml-auto text-[10px] text-fg-subtle">
                                          {formatClock(d.created_at)}
                                        </span>
                                      </button>
                                      {selectedDeliveryId === d.id && (
                                        <div className="ml-3 mt-1 space-y-1 border-l border-line pl-2 text-[10px] text-fg-muted">
                                          {attempts.length === 0
                                            ? 'No attempt rows.'
                                            : attempts.map((a) => (
                                                <div key={a.attempt_no} className="font-mono">
                                                  #{a.attempt_no} · {a.outcome} · HTTP{' '}
                                                  {a.http_status ?? '—'} · v{a.secret_version}
                                                  {a.error_excerpt ? ` · ${a.error_excerpt}` : ''}
                                                </div>
                                              ))}
                                        </div>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'overview' && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded border border-line bg-canvas p-4 text-xs">
                <h2 className="font-semibold text-fg">Connection</h2>
                <dl className="mt-2 space-y-1.5 text-[11px]">
                  <div className="flex justify-between">
                    <dt className="text-fg-subtle">Mode</dt>
                    <dd className="font-mono uppercase text-fg">{mode}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-fg-subtle">Stream status</dt>
                    <dd className="font-mono uppercase text-fg">{status}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-fg-subtle">Target</dt>
                    <dd className="truncate font-mono text-fg-muted">
                      {mode === 'team'
                        ? (connection?.serverUrl ?? '—')
                        : `127.0.0.1 (${shortId(bootstrap?.device_id)})`}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-fg-subtle">Loaded events</dt>
                    <dd className="font-mono text-fg">{events.length}</dd>
                  </div>
                </dl>
                <button
                  type="button"
                  onClick={() => {
                    onDone();
                    setSettingsOpen(true);
                  }}
                  className="mt-4 rounded border border-line px-3 py-1.5 text-xs text-fg hover:border-accent"
                >
                  Open Connection settings…
                </button>
              </div>

              <div className="rounded border border-line bg-canvas p-4 text-xs">
                <h2 className="font-semibold text-fg">Retention &amp; Compaction</h2>
                <p className="mt-2 text-[11px] leading-relaxed text-fg-muted">
                  Inspect exact database counts, partition status, and run dry-run or manual
                  allowlisted telemetry compaction for local SQLite or team Postgres.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onDone();
                    setRetentionOpen(true);
                  }}
                  className="mt-4 rounded border border-line px-3 py-1.5 text-xs text-fg hover:border-accent"
                >
                  Open Retention &amp; Compaction…
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
