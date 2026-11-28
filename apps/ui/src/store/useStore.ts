import { create } from 'zustand';
import { api, bootstrap, type CreateTaskInput } from '../api/client.js';
import { teamClient, type CreateTeamTaskInput } from '../api/team.js';
import { SseClient } from '../api/sse.js';
import { categoryOf, eventSummary } from '../lib/format.js';
import { clearConnection, loadConnection, saveConnection } from '../lib/connection.js';
import { deriveSessions } from '../lib/sessions.js';
import {
  str,
  type AdapterManifest,
  type Bootstrap,
  type CompactionNotice,
  type ConnectionStatus,
  type DaemonConfigSummary,
  type DirectoryEntry,
  type Mode,
  type Notification,
  type NotificationState,
  type Repo,
  type Session,
  type Task,
  type TaskClaimResult,
  type TaskFields,
  type TeamConnection,
  type WeftEvent,
  type WorkspaceView,
} from '../lib/types.js';

const EVENT_CAP = 5000;
const INGEST_FRAME_FALLBACK_MS = 16;
const LIST_REFRESH_MS = 4000;

export type ListTab = 'sessions' | 'tasks' | 'repos' | 'inbox';

export interface Filters {
  category: string | null;
  session: string | null;
  repo: string | null;
  task: string | null;
  search: string;
}

export interface StoreState {
  ready: boolean;
  error: string | null;
  mode: Mode;
  connection: TeamConnection | null;
  bootstrap: Bootstrap | null;
  status: ConnectionStatus;
  events: WeftEvent[];
  cursor: number;
  sessions: Session[];
  tasks: Task[];
  repos: Repo[];
  directory: DirectoryEntry[];
  notifications: Notification[];
  inboxState: NotificationState;
  backend: string | null;
  config: DaemonConfigSummary | null;
  adapters: AdapterManifest[];
  filters: Filters;
  listTab: ListTab;
  activeView: WorkspaceView;
  selectedEventId: string | null;
  selectedSessionId: string | null;
  selectedTaskId: string | null;
  selectedNotificationId: string | null;
  focusedGroupId: string | null;
  groupToggleSignal: { groupId: string; tick: number } | null;
  promptJumpSignal: { dir: -1 | 1; tick: number } | null;
  paletteOpen: boolean;
  settingsOpen: boolean;
  retentionOpen: boolean;
  adminOpen: boolean;
  shortcutHelpOpen: boolean;
  compactionNotice: CompactionNotice | null;
  init: () => Promise<void>;
  connectLocal: () => Promise<void>;
  connectTeam: (connection: TeamConnection) => Promise<void>;
  disconnectTeam: () => Promise<void>;
  ingest: (event: WeftEvent) => void;
  setStatus: (status: ConnectionStatus) => void;
  refreshLists: () => Promise<void>;
  refreshConfig: () => Promise<void>;
  createTask: (input: CreateTaskInput) => Promise<void>;
  updateTask: (id: string, version: number, fields: TaskFields) => Promise<Task>;
  transitionTask: (id: string, version: number, to: string, reason?: string) => Promise<void>;
  claimTask: (id: string, baseVersion: number, provisional?: boolean) => Promise<TaskClaimResult>;
  releaseTask: (id: string, baseVersion: number) => Promise<Task>;
  resolveTaskEditConflict: (id: string, version: number, fields: TaskFields) => Promise<Task>;
  triageNotification: (id: string, state: NotificationState) => Promise<void>;
  setInboxState: (state: NotificationState) => void;
  setFilter: (patch: Partial<Filters>) => void;
  clearFilters: () => void;
  setListTab: (tab: ListTab) => void;
  setActiveView: (view: WorkspaceView) => void;
  selectEvent: (id: string | null) => void;
  selectSession: (id: string | null) => void;
  selectTask: (id: string | null) => void;
  selectNotification: (id: string | null) => void;
  setFocusedGroupId: (id: string | null) => void;
  toggleFocusedGroup: () => void;
  jumpPromptTurn: (dir: -1 | 1) => void;
  navigateList: (delta: 1 | -1) => void;
  setPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setRetentionOpen: (open: boolean) => void;
  setAdminOpen: (open: boolean) => void;
  setShortcutHelpOpen: (open: boolean) => void;
  noticeCompaction: (notice: CompactionNotice) => void;
  clearCompactionNotice: () => void;
}

const EMPTY_FILTERS: Filters = {
  category: null,
  session: null,
  repo: null,
  task: null,
  search: '',
};
const seen = new Set<string>();
let pendingEvents: WeftEvent[] = [];
let ingestTimer: ReturnType<typeof setTimeout> | null = null;
let ingestFrame: number | null = null;
let sse: SseClient | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let initialized = false;

function resetPendingEvents(): void {
  if (ingestTimer) clearTimeout(ingestTimer);
  if (ingestFrame !== null) cancelAnimationFrame(ingestFrame);
  ingestTimer = null;
  ingestFrame = null;
  pendingEvents = [];
}

function flushPendingEvents(): void {
  ingestTimer = null;
  ingestFrame = null;
  if (pendingEvents.length === 0) return;
  const incoming = pendingEvents;
  pendingEvents = [];
  const events = [...useStore.getState().events, ...incoming];
  let cursor = useStore.getState().cursor;
  for (const event of incoming) {
    const seq = event.global_seq ?? event.rowid;
    if (seq !== undefined && seq > cursor) cursor = seq;
  }
  if (events.length > EVENT_CAP) {
    const dropped = events.splice(0, events.length - EVENT_CAP);
    for (const event of dropped) seen.delete(event.event_id);
  }
  if (
    useStore.getState().mode === 'team' &&
    incoming.some((event) => event.type.startsWith('session.'))
  ) {
    useStore.setState({ events, cursor, sessions: deriveSessions(events) });
  } else {
    useStore.setState({ events, cursor });
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function stepIndex(length: number, currentIndex: number, delta: 1 | -1): number {
  if (currentIndex === -1) return delta === 1 ? 0 : length - 1;
  return (currentIndex + delta + length) % length;
}

/** Global Zustand store for connection state, live stream, lists, and navigation. */
export const useStore = create<StoreState>((set, get) => ({
  ready: false,
  error: null,
  mode: 'local',
  connection: null,
  bootstrap: null,
  status: 'connecting',
  events: [],
  cursor: 0,
  sessions: [],
  tasks: [],
  repos: [],
  directory: [],
  notifications: [],
  inboxState: 'inbox',
  backend: null,
  config: null,
  adapters: [],
  filters: EMPTY_FILTERS,
  listTab: 'sessions',
  activeView: 'stream',
  selectedEventId: null,
  selectedSessionId: null,
  selectedTaskId: null,
  selectedNotificationId: null,
  focusedGroupId: null,
  groupToggleSignal: null,
  promptJumpSignal: null,
  paletteOpen: false,
  settingsOpen: false,
  retentionOpen: false,
  adminOpen: false,
  shortcutHelpOpen: false,
  compactionNotice: null,

  async init() {
    if (initialized) return;
    initialized = true;
    const saved = loadConnection();
    if (saved) await get().connectTeam(saved);
    else await get().connectLocal();
  },

  async connectLocal() {
    sse?.stop();
    resetPendingEvents();
    seen.clear();
    if (refreshTimer) clearInterval(refreshTimer);
    set({
      mode: 'local',
      connection: null,
      bootstrap: null,
      ready: false,
      error: null,
      status: 'connecting',
      events: [],
      cursor: 0,
      sessions: [],
      tasks: [],
      repos: [],
      directory: [],
      notifications: [],
      backend: null,
      config: null,
      adapters: [],
      listTab: 'sessions',
      activeView: 'stream',
      selectedEventId: null,
      selectedSessionId: null,
      selectedTaskId: null,
      selectedNotificationId: null,
    });
    sse = new SseClient(
      {
        onEvent: (e) => get().ingest(e),
        onStatus: (s) => get().setStatus(s),
      },
      { onCompaction: (notice) => get().noticeCompaction(notice) },
    );
    try {
      const b = await bootstrap();
      set({ bootstrap: b, ready: true, error: null });
      await get().refreshLists();
      void get().refreshConfig();
      sse.start(0);
      refreshTimer = setInterval(() => void get().refreshLists(), LIST_REFRESH_MS);
    } catch (err) {
      set({ error: errorMessage(err), status: 'offline' });
    }
  },

  async connectTeam(connection) {
    sse?.stop();
    resetPendingEvents();
    seen.clear();
    if (refreshTimer) clearInterval(refreshTimer);
    saveConnection(connection);
    set({
      mode: 'team',
      connection,
      bootstrap: null,
      ready: false,
      error: null,
      status: 'connecting',
      events: [],
      cursor: 0,
      sessions: [],
      tasks: [],
      repos: [],
      directory: [],
      notifications: [],
      backend: null,
      config: null,
      adapters: [],
      listTab: 'sessions',
      activeView: 'stream',
      selectedEventId: null,
      selectedSessionId: null,
      selectedTaskId: null,
      selectedNotificationId: null,
    });
    const team = teamClient(connection);
    try {
      // Probe an authenticated, project-scoped read so a bad token/URL fails fast.
      const m = await team.members();
      set({ directory: m.members, ready: true, error: null });
      await get().refreshLists();
      sse = new SseClient(
        {
          onEvent: (e) => get().ingest(e),
          onStatus: (s) => get().setStatus(s),
        },
        {
          baseUrl: connection.serverUrl,
          projectId: connection.projectId,
          headers: { authorization: `Bearer ${connection.token}` },
          onResync: () => void get().refreshLists(),
          onCompaction: (notice) => get().noticeCompaction(notice),
        },
      );
      sse.start(0);
      refreshTimer = setInterval(() => void get().refreshLists(), LIST_REFRESH_MS);
    } catch (err) {
      set({ error: errorMessage(err), status: 'offline' });
    }
  },

  async disconnectTeam() {
    clearConnection();
    await get().connectLocal();
  },

  ingest(event) {
    if (seen.has(event.event_id)) return;
    seen.add(event.event_id);
    pendingEvents.push(event);
    if (pendingEvents.length >= EVENT_CAP) flushPendingEvents();
    else if (!ingestTimer && ingestFrame === null) {
      // One store update per rendered frame bounds flood work without delaying sparse events.
      if (typeof requestAnimationFrame === 'function')
        ingestFrame = requestAnimationFrame(flushPendingEvents);
      else ingestTimer = setTimeout(flushPendingEvents, INGEST_FRAME_FALLBACK_MS);
    }
  },

  setStatus(status) {
    set({ status });
  },

  async refreshLists() {
    const { mode, connection } = get();
    if (mode === 'team' && connection) {
      try {
        const team = teamClient(connection);
        const [t, n, m] = await Promise.all([
          team.tasks(),
          team.notifications(get().inboxState),
          team.members(),
        ]);
        set({
          tasks: t.tasks,
          notifications: n.notifications,
          directory: m.members,
          sessions: deriveSessions(get().events),
          repos: [],
          backend: null,
        });
      } catch {
        /* server unreachable; retain last-known lists */
      }
      return;
    }
    try {
      const [s, t, r] = await Promise.all([api.sessions(), api.tasks(), api.repos()]);
      set({ sessions: s.sessions, tasks: t.tasks, repos: r.repos, backend: r.backend });
    } catch {
      /* daemon unreachable; retain last-known lists */
    }
  },

  async refreshConfig() {
    if (get().mode !== 'local') return;
    const [cfg, adp] = await Promise.all([
      api.config().catch(() => null),
      api.adapters().catch(() => null),
    ]);
    set({
      ...(cfg ? { config: cfg } : {}),
      ...(adp ? { adapters: adp.adapters } : {}),
    });
  },

  async createTask(input) {
    const { mode, connection } = get();
    if (mode === 'team' && connection) {
      const teamInput: CreateTeamTaskInput = {
        title: input.title,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.repoId !== undefined ? { repoId: input.repoId } : {}),
        ...(input.expectedModules !== undefined ? { expectedModules: input.expectedModules } : {}),
        ...(input.expectedFiles !== undefined ? { expectedFiles: input.expectedFiles } : {}),
        ...(input.branch !== undefined ? { branch: input.branch } : {}),
        ...(input.parentTaskId !== undefined ? { parentTaskId: input.parentTaskId } : {}),
        ...(input.state !== undefined ? { state: input.state } : {}),
        ...(input.acceptanceCriteria !== undefined
          ? {
              acceptanceCriteria: input.acceptanceCriteria
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean),
            }
          : {}),
      };
      await teamClient(connection).createTask(teamInput);
    } else {
      await api.createTask(input);
    }
    await get().refreshLists();
  },

  async updateTask(id, version, fields) {
    const { mode, connection } = get();
    const res =
      mode === 'team' && connection
        ? await teamClient(connection).updateTask(id, version, fields)
        : await api.updateTask(id, version, fields);
    await get().refreshLists();
    return res.task;
  },

  async transitionTask(id, version, to, reason) {
    const { mode, connection } = get();
    if (mode === 'team' && connection)
      await teamClient(connection).transitionTask(id, version, to, reason);
    else await api.transitionTask(id, version, to, reason);
    await get().refreshLists();
  },

  async claimTask(id, baseVersion, provisional) {
    const { mode, connection } = get();
    if (mode === 'team' && connection) {
      const result = await teamClient(connection).claimTask(id, {
        baseVersion,
        ...(provisional !== undefined ? { provisional } : {}),
      });
      await get().refreshLists();
      return result;
    }
    const res = await api.transitionTask(id, baseVersion, 'claimed');
    await get().refreshLists();
    return { ok: true, task: res.task, provisional: false };
  },

  async releaseTask(id, baseVersion) {
    const { mode, connection } = get();
    const res =
      mode === 'team' && connection
        ? await teamClient(connection).releaseTask(id, baseVersion)
        : await api.transitionTask(id, baseVersion, 'ready');
    await get().refreshLists();
    return res.task;
  },

  async resolveTaskEditConflict(id, version, fields) {
    const { mode, connection } = get();
    const res =
      mode === 'team' && connection
        ? await teamClient(connection).resolveEditConflict(id, version, fields)
        : await api.updateTask(id, version, fields);
    await get().refreshLists();
    return res.task;
  },

  async triageNotification(id, state) {
    const connection = get().connection;
    if (!connection) return;
    await teamClient(connection).setNotificationState(id, state);
    await get().refreshLists();
    if (!get().notifications.some((n) => n.id === id)) set({ selectedNotificationId: null });
  },

  setInboxState(inboxState) {
    set({ inboxState, selectedNotificationId: null });
    void get().refreshLists();
  },

  setFilter(patch) {
    set({ filters: { ...get().filters, ...patch } });
  },

  clearFilters() {
    set({ filters: EMPTY_FILTERS });
  },

  setListTab(listTab) {
    set({ listTab });
  },

  setActiveView(activeView) {
    set({ activeView });
  },

  selectEvent(selectedEventId) {
    set({ selectedEventId });
  },

  selectSession(selectedSessionId) {
    set({
      selectedSessionId,
      selectedEventId: null,
      selectedTaskId: null,
      selectedNotificationId: null,
      filters: { ...get().filters, session: selectedSessionId },
    });
  },

  selectTask(selectedTaskId) {
    set({
      selectedTaskId,
      selectedEventId: null,
      selectedNotificationId: null,
      filters: { ...get().filters, task: selectedTaskId },
    });
  },

  selectNotification(selectedNotificationId) {
    set({
      selectedNotificationId,
      selectedEventId: null,
      selectedTaskId: null,
      selectedSessionId: null,
    });
  },

  setFocusedGroupId(focusedGroupId) {
    set({ focusedGroupId });
  },

  toggleFocusedGroup() {
    set((s) =>
      s.focusedGroupId
        ? {
            groupToggleSignal: {
              groupId: s.focusedGroupId,
              tick: (s.groupToggleSignal?.tick ?? 0) + 1,
            },
          }
        : s,
    );
  },

  jumpPromptTurn(dir) {
    set((s) => ({
      promptJumpSignal: { dir, tick: (s.promptJumpSignal?.tick ?? 0) + 1 },
    }));
  },

  navigateList(delta) {
    const state = get();
    if (state.listTab === 'sessions' && state.sessions.length > 0) {
      const idx = state.sessions.findIndex((s) => s.session_id === state.selectedSessionId);
      const next = state.sessions[stepIndex(state.sessions.length, idx, delta)];
      if (next) state.selectSession(next.session_id);
      return;
    }
    if (state.listTab === 'tasks' && state.tasks.length > 0) {
      const idx = state.tasks.findIndex((t) => t.task_id === state.selectedTaskId);
      const next = state.tasks[stepIndex(state.tasks.length, idx, delta)];
      if (next) state.selectTask(next.task_id);
      return;
    }
    if (state.listTab === 'inbox' && state.notifications.length > 0) {
      const idx = state.notifications.findIndex((n) => n.id === state.selectedNotificationId);
      const next = state.notifications[stepIndex(state.notifications.length, idx, delta)];
      if (next) state.selectNotification(next.id);
      return;
    }
    if (state.listTab === 'repos' && state.repos.length > 0) {
      const idx = state.repos.findIndex((r) => r.repo_id === state.filters.repo);
      const next = state.repos[stepIndex(state.repos.length, idx, delta)];
      if (next) state.setFilter({ repo: next.repo_id });
    }
  },

  setPaletteOpen(paletteOpen) {
    set({ paletteOpen });
  },

  setSettingsOpen(settingsOpen) {
    set({ settingsOpen });
  },

  setRetentionOpen(retentionOpen) {
    set({ retentionOpen });
  },

  setAdminOpen(adminOpen) {
    set({ adminOpen });
  },

  setShortcutHelpOpen(shortcutHelpOpen) {
    set({ shortcutHelpOpen });
  },

  noticeCompaction(notice) {
    set({ compactionNotice: notice });
  },

  clearCompactionNotice() {
    set({ compactionNotice: null });
  },
}));

/** Pure filter used with useMemo in the stream workspace. */
export function filterEvents(events: WeftEvent[], filters: Filters): WeftEvent[] {
  const { category, session, repo, task, search } = filters;
  const q = search.trim().toLowerCase();
  if (!category && !session && !repo && !task && !q) return events;
  return events.filter((e) => {
    if (session && e.session_id !== session) return false;
    if (repo && e.repo_id !== repo) return false;
    if (task && e.task_id !== task) return false;
    if (category && categoryOf(e.type) !== category) return false;
    if (q) {
      const haystack = `${e.type} ${eventSummary(e)} ${str(e.payload, 'path') ?? ''}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}
