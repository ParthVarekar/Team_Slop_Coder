import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { ProvisioningError, ProvisioningService } from './provisioning.js';
import { TaskError, TaskService } from './tasks-service.js';

interface RecordedQuery {
  sql: string;
  params: unknown[] | undefined;
}

function createMockPool(
  handler: (sql: string, params: unknown[] | undefined) => { rows: Record<string, unknown>[] },
): { pool: Pool; queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = [];
  const exec = async (sql: string, params?: unknown[]) => {
    queries.push({ sql, params });
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    return handler(sql, params);
  };
  const client = {
    query: vi.fn(exec),
    release: vi.fn(),
  };
  const pool = {
    query: vi.fn(exec),
    connect: vi.fn(async () => client),
  } as unknown as Pool;
  return { pool, queries };
}

describe('ProvisioningService unit behavior (mocked pool)', () => {
  it('validates org, team, project, and user inputs with Zod', async () => {
    const { pool } = createMockPool(() => ({ rows: [] }));
    const service = new ProvisioningService(pool);

    await expect(service.createOrg({ name: '', slug: 'valid' })).rejects.toMatchObject({
      status: 400,
      code: 'validation',
    });
    await expect(service.createOrg({ name: 'Org', slug: 'bad slug!' })).rejects.toMatchObject({
      status: 400,
      code: 'validation',
    });
    await expect(
      service.createTeam({ orgId: '', name: 'Team', slug: 'team' }),
    ).rejects.toMatchObject({ status: 400, code: 'validation' });
    await expect(
      service.createProject(
        { teamId: 'team_1', name: 'Proj', slug: '../bad' },
        { system: 'admin' },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'validation' });
    await expect(
      service.createUser({ orgId: 'org_1', email: 'not-an-email' }),
    ).rejects.toMatchObject({ status: 400, code: 'validation' });
  });

  it('maps Postgres duplicate slug (23505) to 409 conflict and missing parent FK to 404', async () => {
    const dupPool = createMockPool((sql) => {
      if (sql.includes('INSERT INTO organizations')) {
        const err = Object.assign(new Error('duplicate key'), { code: '23505' });
        throw err;
      }
      return { rows: [] };
    });
    const dupService = new ProvisioningService(dupPool.pool);
    await expect(dupService.createOrg({ name: 'Acme', slug: 'acme' })).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
    });

    const missingParentPool = createMockPool(() => ({ rows: [] }));
    const missingService = new ProvisioningService(missingParentPool.pool);
    await expect(
      missingService.createTeam({ orgId: 'org_missing', name: 'Core', slug: 'core' }),
    ).rejects.toMatchObject({ status: 404, code: 'not_found' });
    await expect(
      missingService.createProject(
        { teamId: 'team_missing', name: 'App', slug: 'app' },
        { system: 'weft-admin' },
      ),
    ).rejects.toMatchObject({ status: 404, code: 'not_found' });
    await expect(
      missingService.createUser({ orgId: 'org_missing', email: 'dev@example.invalid' }),
    ).rejects.toBeInstanceOf(ProvisioningError);
  });

  it('records a project-scoped audit row when creating a project', async () => {
    const { pool, queries } = createMockPool((sql, params) => {
      if (sql.includes('SELECT 1 FROM teams')) return { rows: [{ ok: 1 }] };
      if (sql.includes('INSERT INTO projects')) {
        return {
          rows: [
            {
              id: params?.[0],
              team_id: params?.[1],
              name: params?.[2],
              slug: params?.[3],
              settings: { defaultBranch: 'main' },
            },
          ],
        };
      }
      return { rows: [] };
    });
    const service = new ProvisioningService(pool);
    const project = await service.createProject(
      { teamId: 'team_1', name: 'Weft', slug: 'weft', settings: { defaultBranch: 'main' } },
      { system: 'weft-admin' },
    );

    expect(project.id).toMatch(/^proj_/);
    expect(project.settings).toEqual({ defaultBranch: 'main' });
    const auditInsert = queries.find((q) => q.sql.includes('INSERT INTO audit_records'));
    expect(auditInsert).toBeDefined();
    expect(auditInsert?.params?.[0]).toBe(project.id);
    expect(auditInsert?.params?.[2]).toBe('project.created');
  });
});

describe('TaskService comments unit behavior (mocked pool)', () => {
  it('validates blank comment bodies and rejects missing tasks', async () => {
    const { pool } = createMockPool(() => ({ rows: [] }));
    const tasks = new TaskService(pool);

    await expect(
      tasks.addComment('proj_1', 'task_1', '   ', {
        actor: { user_id: 'user_1', agent: null },
        deviceId: 'dev_1',
      }),
    ).rejects.toBeInstanceOf(TaskError);

    await expect(
      tasks.addComment('proj_1', 'task_missing', 'hello', {
        actor: { user_id: 'user_1', agent: null },
        deviceId: 'dev_1',
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('redacts secrets in comment body and emits task.commented coordination event + audit', async () => {
    const secret = `ghp_${'a'.repeat(40)}`;
    const { pool, queries } = createMockPool((sql) => {
      if (sql.includes('FROM tasks WHERE id = $1 AND project_id = $2 FOR UPDATE')) {
        return {
          rows: [
            {
              id: 'task_1',
              project_id: 'proj_1',
              repo_id: 'repo_1',
              number: 1,
              title: 'Fix auth',
              description: null,
              acceptance_criteria: [],
              validation_requirements: {},
              priority: 'P1',
              state: 'in_progress',
              expected_modules: [],
              expected_files: [],
              branch: null,
              workspace_id: null,
              version: 2,
              created_by: 'user_1',
              parent_task_id: null,
              edit_conflict: null,
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO project_stream_seq')) {
        return { rows: [{ last_seq: 7 }] };
      }
      return { rows: [] };
    });

    const tasks = new TaskService(pool);
    const comment = await tasks.addComment('proj_1', 'task_1', `token is ${secret}`, {
      actor: { user_id: 'user_1', agent: null },
      deviceId: 'dev_1',
    });

    expect(comment.id).toMatch(/^cmt_/);
    expect(comment.body).not.toContain(secret);
    expect(comment.body).toContain('[REDACTED:');

    const commentInsert = queries.find((q) => q.sql.includes('INSERT INTO task_comments'));
    expect(commentInsert).toBeDefined();
    expect(commentInsert?.params?.[3]).toBe(comment.body);

    const coordInsert = queries.find((q) => q.sql.includes('INSERT INTO coordination_events'));
    expect(coordInsert).toBeDefined();
    expect(coordInsert?.params?.[11]).toBe('task.commented');
    expect(String(coordInsert?.params?.[13])).not.toContain(secret);

    const auditInsert = queries.find((q) => q.sql.includes('INSERT INTO audit_records'));
    expect(auditInsert).toBeDefined();
    expect(auditInsert?.params?.[2]).toBe('task.commented');
  });
});
