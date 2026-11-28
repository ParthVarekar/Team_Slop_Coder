import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { makeId, ulid, PROTOCOL_VERSION } from '@weft/protocol';
import { bootstrapCommand } from './cli.js';
import type { ServerConfig } from './config.js';
import { createServer, type TeamServer } from './server.js';
import { startEmbeddedPostgres, freePort, type EmbeddedCluster } from '../test/embedded.js';

let cluster: EmbeddedCluster;
let server: TeamServer;
let app: FastifyInstance;
let pool: Pool;
let dataDir: string;
const adminSecret = 'test-bootstrap-admin-secret';

beforeAll(async () => {
  cluster = await startEmbeddedPostgres();
  dataDir = mkdtempSync(join(tmpdir(), 'weft-prov-'));
  const config: ServerConfig = {
    dataDir,
    host: '127.0.0.1',
    port: await freePort(),
    databaseUrl: cluster.databaseUrl,
    logLevel: 'fatal',
    corsOrigin: '*',
  };
  server = await createServer(config, { adminSecret });
  app = server.app;
  pool = server.db.pool;
}, 90_000);

afterAll(async () => {
  await server?.close();
  await cluster?.stop();
  if (dataDir) {
    try {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      /* best-effort */
    }
  }
});

type Method = 'GET' | 'POST';
function call(method: Method, url: string, token?: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
}

describe('bootstrap-admin provisioning, comments, event search, and static UI (real Postgres 16)', () => {
  it('provisions org, team, project, and user via bootstrap admin and enforces validation/404/409/audit', async () => {
    const orgRes = await call('POST', '/v1/admin/orgs', adminSecret, {
      name: 'Acme Engineering',
      slug: 'acme-eng',
    });
    expect(orgRes.statusCode).toBe(201);
    const org = orgRes.json().organization as { id: string; name: string; slug: string };
    expect(org.id).toMatch(/^org_/);

    const dupOrg = await call('POST', '/v1/admin/orgs', adminSecret, {
      name: 'Acme Duplicate',
      slug: 'acme-eng',
    });
    expect(dupOrg.statusCode).toBe(409);

    const listOrgs = await call('GET', '/v1/admin/orgs', adminSecret);
    expect(listOrgs.statusCode).toBe(200);
    expect(listOrgs.json().organizations.some((o: { id: string }) => o.id === org.id)).toBe(true);

    const badTeam = await call('POST', '/v1/admin/teams', adminSecret, {
      orgId: 'org_missing',
      name: 'Platform',
      slug: 'platform',
    });
    expect(badTeam.statusCode).toBe(404);

    const teamRes = await call('POST', '/v1/admin/teams', adminSecret, {
      orgId: org.id,
      name: 'Platform',
      slug: 'platform',
    });
    expect(teamRes.statusCode).toBe(201);
    const team = teamRes.json().team as { id: string; orgId: string; slug: string };
    expect(team.id).toMatch(/^team_/);

    const dupTeam = await call('POST', '/v1/admin/teams', adminSecret, {
      orgId: org.id,
      name: 'Platform 2',
      slug: 'platform',
    });
    expect(dupTeam.statusCode).toBe(409);

    const listTeams = await call('GET', `/v1/admin/teams?orgId=${org.id}`, adminSecret);
    expect(listTeams.statusCode).toBe(200);
    expect(listTeams.json().teams).toHaveLength(1);

    const badProject = await call('POST', '/v1/admin/projects', adminSecret, {
      teamId: 'team_missing',
      name: 'Core API',
      slug: 'core-api',
    });
    expect(badProject.statusCode).toBe(404);

    const projRes = await call('POST', '/v1/admin/projects', adminSecret, {
      teamId: team.id,
      name: 'Core API',
      slug: 'core-api',
      settings: { defaultBranch: 'main' },
    });
    expect(projRes.statusCode).toBe(201);
    const project = projRes.json().project as {
      id: string;
      teamId: string;
      slug: string;
      settings: Record<string, unknown>;
    };
    expect(project.id).toMatch(/^proj_/);
    expect(project.settings).toEqual({ defaultBranch: 'main' });

    const dupProj = await call('POST', '/v1/admin/projects', adminSecret, {
      teamId: team.id,
      name: 'Core API 2',
      slug: 'core-api',
    });
    expect(dupProj.statusCode).toBe(409);

    const listProjects = await call('GET', `/v1/admin/projects?teamId=${team.id}`, adminSecret);
    expect(listProjects.statusCode).toBe(200);
    expect(listProjects.json().projects).toHaveLength(1);

    const auditRes = await call('GET', `/v1/admin/audit?projectId=${project.id}`, adminSecret);
    expect(auditRes.statusCode).toBe(200);
    expect(
      (auditRes.json().records as { action: string }[]).some((r) => r.action === 'project.created'),
    ).toBe(true);

    const badUser = await call('POST', '/v1/admin/users', adminSecret, {
      orgId: 'org_missing',
      email: 'alice@acme.invalid',
    });
    expect(badUser.statusCode).toBe(404);

    const invalidEmail = await call('POST', '/v1/admin/users', adminSecret, {
      orgId: org.id,
      email: 'not-an-email',
    });
    expect(invalidEmail.statusCode).toBe(400);

    const userRes = await call('POST', '/v1/admin/users', adminSecret, {
      orgId: org.id,
      email: 'alice@acme.invalid',
      displayName: 'Alice',
      roleGlobal: 'admin',
    });
    expect(userRes.statusCode).toBe(201);
    const user = userRes.json().user as {
      id: string;
      orgId: string;
      email: string;
      displayName: string | null;
      roleGlobal: string;
    };
    expect(user.id).toMatch(/^user_/);
    expect(user.roleGlobal).toBe('admin');

    const listUsers = await call('GET', `/v1/admin/users?orgId=${org.id}`, adminSecret);
    expect(listUsers.statusCode).toBe(200);
    expect(listUsers.json().users).toHaveLength(1);
  });

  it('denies provisioning routes to project-scoped tokens (even admin) with 403 bootstrap_only', async () => {
    const orgRes = await call('POST', '/v1/admin/orgs', adminSecret, {
      name: 'RBAC Org',
      slug: 'rbac-org',
    });
    const orgId = orgRes.json().organization.id as string;
    const teamId = (
      await call('POST', '/v1/admin/teams', adminSecret, {
        orgId,
        name: 'RBAC Team',
        slug: 'rbac-team',
      })
    ).json().team.id as string;
    const projectId = (
      await call('POST', '/v1/admin/projects', adminSecret, {
        teamId,
        name: 'RBAC Proj',
        slug: 'rbac-proj',
      })
    ).json().project.id as string;
    const userId = (
      await call('POST', '/v1/admin/users', adminSecret, {
        orgId,
        email: 'proj-admin@rbac.invalid',
        roleGlobal: 'admin',
      })
    ).json().user.id as string;

    await call('POST', '/v1/admin/members', adminSecret, {
      projectId,
      userId,
      role: 'admin',
    });
    const tokRes = await call('POST', '/v1/admin/tokens', adminSecret, {
      projectId,
      userId,
      role: 'admin',
    });
    expect(tokRes.statusCode).toBe(201);
    const projectAdminToken = tokRes.json().token as string;

    const endpoints: [Method, string, unknown?][] = [
      ['POST', '/v1/admin/orgs', { name: 'X', slug: 'x-denied' }],
      ['GET', '/v1/admin/orgs'],
      ['POST', '/v1/admin/teams', { orgId, name: 'X', slug: 'x-denied' }],
      ['GET', `/v1/admin/teams?orgId=${orgId}`],
      ['POST', '/v1/admin/projects', { teamId, name: 'X', slug: 'x-denied' }],
      ['GET', `/v1/admin/projects?teamId=${teamId}`],
      ['POST', '/v1/admin/users', { orgId, email: 'x@rbac.invalid' }],
      ['GET', `/v1/admin/users?orgId=${orgId}`],
    ];

    for (const [method, url, body] of endpoints) {
      const res = await call(method, url, projectAdminToken, body);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: 'forbidden', reason: 'bootstrap_only' });
    }
  });

  it('runs weft-server bootstrap CLI command idempotently with optional device and --issue-token', async () => {
    const first = await bootstrapCommand({
      'database-url': cluster.databaseUrl,
      'org-name': 'CLI Org',
      'org-slug': 'cli-org',
      'team-name': 'CLI Team',
      'team-slug': 'cli-team',
      'project-name': 'CLI Proj',
      'project-slug': 'cli-proj',
      email: 'cli@example.invalid',
      'display-name': 'CLI User',
      hostname: 'cli-laptop',
      os: 'win32',
      'issue-token': 'true',
      'token-name': 'cli-dev-token',
    });
    expect(first.created).toEqual({
      organization: true,
      team: true,
      project: true,
      user: true,
      membership: true,
      projectMember: true,
      device: true,
    });
    expect(first.device?.hostname).toBe('cli-laptop');
    expect(first.token?.token).toMatch(/^weft_/);

    // Issued token immediately authenticates against the running server
    const tasksRes = await call('GET', '/v1/tasks', first.token?.token);
    expect(tasksRes.statusCode).toBe(200);

    // Second run is idempotent (reuses existing rows without failing)
    const second = await bootstrapCommand({
      'database-url': cluster.databaseUrl,
      'org-name': 'CLI Org',
      'org-slug': 'cli-org',
      'team-name': 'CLI Team',
      'team-slug': 'cli-team',
      'project-name': 'CLI Proj',
      'project-slug': 'cli-proj',
      email: 'cli@example.invalid',
      'display-name': 'CLI User',
      hostname: 'cli-laptop',
      os: 'win32',
    });
    expect(second.organization.id).toBe(first.organization.id);
    expect(second.team.id).toBe(first.team.id);
    expect(second.project.id).toBe(first.project.id);
    expect(second.user.id).toBe(first.user.id);
    expect(second.device?.id).toBe(first.device?.id);
    expect(second.token).toBeUndefined();
    expect(second.created).toEqual({
      organization: false,
      team: false,
      project: false,
      user: false,
      membership: false,
      projectMember: false,
      device: false,
    });
  });

  it('persists redacted task comments, emits task.commented coordination events, and isolates projects', async () => {
    const boot = await bootstrapCommand({
      'database-url': cluster.databaseUrl,
      'org-slug': 'comment-org',
      'team-slug': 'comment-team',
      'project-slug': 'comment-proj',
      email: 'commenter@example.invalid',
      role: 'member',
      'issue-token': 'true',
    });
    const otherBoot = await bootstrapCommand({
      'database-url': cluster.databaseUrl,
      'org-slug': 'comment-org-b',
      'team-slug': 'comment-team-b',
      'project-slug': 'comment-proj-b',
      email: 'other@example.invalid',
      role: 'member',
      'issue-token': 'true',
    });

    const memberToken = boot.token?.token as string;
    const otherToken = otherBoot.token?.token as string;
    const projectId = boot.project.id;

    const createTask = await call('POST', '/v1/tasks', memberToken, {
      title: 'Verify comment wiring',
    });
    expect(createTask.statusCode).toBe(201);
    const taskId = createTask.json().task.id as string;

    const secret = `ghp_${'z'.repeat(40)}`;
    const addRes = await call('POST', `/v1/tasks/${taskId}/comments`, memberToken, {
      body: `Investigated with token ${secret}`,
    });
    expect(addRes.statusCode).toBe(201);
    const comment = addRes.json().comment as {
      id: string;
      task_id: string;
      body: string;
      author: { user_id: string };
      ts: string;
    };
    expect(comment.id).toMatch(/^cmt_/);
    expect(comment.task_id).toBe(taskId);
    expect(comment.author.user_id).toBe(boot.user.id);
    expect(comment.body).not.toContain(secret);
    expect(comment.body).toContain('[REDACTED:');

    const listRes = await call('GET', `/v1/tasks/${taskId}/comments`, memberToken);
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().comments).toHaveLength(1);
    expect(listRes.json().comments[0].id).toBe(comment.id);

    const coord = await pool.query(
      `SELECT type, payload FROM coordination_events WHERE project_id = $1 AND task_id = $2 AND type = 'task.commented'`,
      [projectId, taskId],
    );
    expect(coord.rows).toHaveLength(1);
    expect(coord.rows[0].payload.body).toBe(comment.body);

    // Cross-project token cannot read or write comments on another project's task
    const crossRead = await call(
      'GET',
      `/v1/tasks/${taskId}/comments?projectId=${projectId}`,
      otherToken,
    );
    expect(crossRead.statusCode).toBe(403);
    const crossMissing = await call('GET', `/v1/tasks/${taskId}/comments`, otherToken);
    expect(crossMissing.statusCode).toBe(404);
  });

  it('supports keyset-paginated historical event search with ILIKE and scoping filters', async () => {
    const boot = await bootstrapCommand({
      'database-url': cluster.databaseUrl,
      'org-slug': 'search-org',
      'team-slug': 'search-team',
      'project-slug': 'search-proj',
      email: 'search@example.invalid',
      role: 'viewer',
      'issue-token': 'true',
    });
    const viewerToken = boot.token?.token as string;
    const projectId = boot.project.id;
    const otherProjectId = makeId('project');
    const dev = makeId('device');
    const sesA = makeId('session');
    const sesB = makeId('session');
    const taskA = makeId('task');
    const repoA = makeId('repo');

    const mkEvt = (
      type: string,
      payload: Record<string, unknown>,
      opts: { projectId?: string; sessionId?: string; taskId?: string; repoId?: string } = {},
    ) => ({
      v: PROTOCOL_VERSION,
      event_id: ulid(),
      device_id: dev,
      project_id: opts.projectId ?? projectId,
      ...(opts.sessionId ? { session_id: opts.sessionId } : {}),
      ...(opts.taskId ? { task_id: opts.taskId } : {}),
      ...(opts.repoId ? { repo_id: opts.repoId } : {}),
      ts: new Date().toISOString(),
      type,
      actor: { user_id: boot.user.id, agent: null },
      privacy: 'metadata',
      payload,
    });

    const ingestRes = await call('POST', '/v1/ingest', adminSecret, {
      events: [
        mkEvt(
          'tool.post',
          { tool_name: 'Bash', success: true, output_excerpt: '100% pass needle_alpha' },
          { sessionId: sesA, taskId: taskA, repoId: repoA },
        ),
        mkEvt(
          'file.changed',
          { path: 'src/needle_alpha.ts', change_kind: 'modify', source: 'watcher' },
          { sessionId: sesA, taskId: taskA, repoId: repoA },
        ),
        mkEvt(
          'tool.post',
          { tool_name: 'Read', success: true, output_excerpt: 'needle_alpha second' },
          { sessionId: sesB, repoId: repoA },
        ),
        mkEvt(
          'tool.post',
          { tool_name: 'Bash', success: true, output_excerpt: 'unrelated' },
          { sessionId: sesB },
        ),
        mkEvt(
          'tool.post',
          { tool_name: 'Bash', success: true, output_excerpt: 'needle_alpha' },
          { projectId: otherProjectId },
        ),
      ],
    });
    expect(ingestRes.statusCode).toBe(202);
    const ingestBody = ingestRes.json() as { accepted: unknown[]; rejected: unknown[] };
    expect(ingestBody.rejected).toEqual([]);
    expect(ingestBody.accepted).toHaveLength(5);

    // Search q matches type or payload text, scoped strictly to projectId
    const qRes = await call('GET', '/v1/events/search?q=NEEDLE_ALPHA&limit=2', viewerToken);
    expect(qRes.statusCode).toBe(200);
    const page1 = qRes.json() as {
      events: { global_seq: number; project_id: string }[];
      has_more: boolean;
      next_before_seq: number | null;
    };
    expect(page1.events).toHaveLength(2);
    expect(page1.events.every((e) => e.project_id === projectId)).toBe(true);
    expect(page1.has_more).toBe(true);
    expect(page1.next_before_seq).toBe(page1.events[1]?.global_seq);

    // Keyset page 2 via beforeSeq
    const page2Res = await call(
      'GET',
      `/v1/events/search?q=NEEDLE_ALPHA&limit=2&beforeSeq=${page1.next_before_seq}`,
      viewerToken,
    );
    expect(page2Res.statusCode).toBe(200);
    const page2 = page2Res.json() as {
      events: { global_seq: number }[];
      has_more: boolean;
      next_before_seq: number | null;
    };
    expect(page2.events).toHaveLength(1);
    expect(page2.has_more).toBe(false);
    expect(page2.next_before_seq).toBeNull();
    expect(page2.events[0]!.global_seq).toBeLessThan(page1.events[1]!.global_seq);

    // Escaped wildcard character % matches literal % only
    const pctRes = await call('GET', '/v1/events/search?q=100%25', viewerToken);
    expect(pctRes.statusCode).toBe(200);
    expect(pctRes.json().events).toHaveLength(1);

    // Filter by type, sessionId, taskId, repoId and forward keyset afterSeq
    const filtered = await call(
      'GET',
      `/v1/events/search?type=file.changed&sessionId=${sesA}&taskId=${taskA}&repoId=${repoA}`,
      viewerToken,
    );
    expect(filtered.statusCode).toBe(200);
    expect(filtered.json().events).toHaveLength(1);

    const ascPage = await call('GET', '/v1/events/search?afterSeq=0&limit=2', viewerToken);
    expect(ascPage.statusCode).toBe(200);
    expect(ascPage.json().events.map((e: { global_seq: number }) => e.global_seq)).toEqual([1, 2]);
    expect(ascPage.json().next_after_seq).toBe(2);

    // Rejects limit > 500
    const overLimit = await call('GET', '/v1/events/search?limit=501', viewerToken);
    expect(overLimit.statusCode).toBe(400);

    // Rejects cross-project search
    const cross = await call('GET', `/v1/events/search?projectId=${otherProjectId}`, viewerToken);
    expect(cross.statusCode).toBe(403);
  });

  it('serves static UI over createServer only when uiDir is configured', async () => {
    const uiDir = mkdtempSync(join(tmpdir(), 'weft-srv-ui-'));
    try {
      mkdirSync(join(uiDir, 'assets'), { recursive: true });
      writeFileSync(join(uiDir, 'index.html'), '<html><body>Built UI</body></html>');
      writeFileSync(join(uiDir, 'assets', 'index-1234abcd.js'), 'export const x = 1;');

      // Disabled by default (the main test server has no uiDir)
      expect((await call('GET', '/')).statusCode).toBe(404);

      const uiServer = await createServer(
        {
          dataDir,
          host: '127.0.0.1',
          port: await freePort(),
          databaseUrl: cluster.databaseUrl,
          logLevel: 'fatal',
          corsOrigin: '*',
          uiDir,
        },
        { adminSecret },
      );
      try {
        const root = await uiServer.app.inject({ method: 'GET', url: '/' });
        expect(root.statusCode).toBe(200);
        expect(root.body).toContain('Built UI');

        const asset = await uiServer.app.inject({
          method: 'GET',
          url: '/assets/index-1234abcd.js',
        });
        expect(asset.statusCode).toBe(200);
        expect(asset.headers['content-type']).toContain('application/javascript');

        // /v1/* still enforces auth and never falls back to index.html
        const apiUnauth = await uiServer.app.inject({ method: 'GET', url: '/v1/tasks' });
        expect(apiUnauth.statusCode).toBe(401);

        const apiMissing = await uiServer.app.inject({
          method: 'GET',
          url: '/v1/missing-route',
          headers: { authorization: `Bearer ${adminSecret}` },
        });
        expect(apiMissing.statusCode).toBe(404);
        expect(apiMissing.body).not.toContain('Built UI');

        const health = await uiServer.app.inject({ method: 'GET', url: '/healthz' });
        expect(health.statusCode).toBe(200);
        expect(health.json()).toMatchObject({ ok: true, database: 'up' });
      } finally {
        await uiServer.close();
      }
    } finally {
      rmSync(uiDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
