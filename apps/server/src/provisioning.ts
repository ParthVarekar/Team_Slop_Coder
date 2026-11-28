import { createHash } from 'node:crypto';
import type { Client, Pool } from 'pg';
import { z } from 'zod';
import { makeId, type Actor } from '@weft/protocol';
import type { Logger } from '@weft/core';
import { recordAudit } from './audit.js';
import { AuthService, ROLES, type DeviceInfo, type IssuedToken, type Role } from './auth.js';
import { clientExecutor, withTransaction } from './pg.js';

export type ProvisioningErrorCode = 'validation' | 'not_found' | 'conflict';

export class ProvisioningError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: ProvisioningErrorCode,
    readonly reason: string,
    message?: string,
  ) {
    super(message ?? reason);
    this.name = 'ProvisioningError';
  }
}

export const SlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
    'slug must start with an alphanumeric character and contain only A-Za-z0-9._-',
  );

export const CreateOrgSchema = z.object({
  name: z.string().trim().min(1).max(200),
  slug: SlugSchema,
});
export type CreateOrgInput = z.input<typeof CreateOrgSchema>;

export const CreateTeamSchema = z.object({
  orgId: z.string().trim().min(1),
  name: z.string().trim().min(1).max(200),
  slug: SlugSchema,
});
export type CreateTeamInput = z.input<typeof CreateTeamSchema>;

export const CreateProjectSchema = z.object({
  teamId: z.string().trim().min(1),
  name: z.string().trim().min(1).max(200),
  slug: SlugSchema,
  settings: z.record(z.unknown()).default({}),
});
export type CreateProjectInput = z.input<typeof CreateProjectSchema>;

export const CreateUserSchema = z.object({
  orgId: z.string().trim().min(1),
  email: z.string().trim().email().max(320),
  displayName: z.string().trim().min(1).max(200).optional(),
  roleGlobal: z.enum(ROLES).default('member'),
});
export type CreateUserInput = z.input<typeof CreateUserSchema>;

export const BootstrapSchema = z.object({
  orgName: z.string().trim().min(1).max(200).default('Local organization'),
  orgSlug: SlugSchema.default('local'),
  teamName: z.string().trim().min(1).max(200).default('Local team'),
  teamSlug: SlugSchema.default('local'),
  projectName: z.string().trim().min(1).max(200).default('Local project'),
  projectSlug: SlugSchema.default('local'),
  email: z.string().trim().email().max(320).default('developer@example.invalid'),
  displayName: z.string().trim().min(1).max(200).default('Developer'),
  role: z.enum(ROLES).default('admin'),
  roleGlobal: z.enum(ROLES).optional(),
  deviceId: z.string().trim().min(1).optional(),
  hostname: z.string().trim().min(1).max(200).optional(),
  os: z.string().trim().min(1).max(100).optional(),
  withDevice: z.boolean().default(false),
  issueToken: z.boolean().default(false),
  tokenName: z.string().trim().min(1).max(200).optional(),
  expiresInDays: z.number().int().min(1).max(3650).optional(),
});
export type BootstrapInput = z.input<typeof BootstrapSchema>;

export interface OrganizationInfo {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
}

export interface TeamInfo {
  id: string;
  orgId: string;
  name: string;
  slug: string;
}

export interface ProjectInfo {
  id: string;
  teamId: string;
  name: string;
  slug: string;
  settings: Record<string, unknown>;
}

export interface UserInfo {
  id: string;
  orgId: string;
  email: string;
  displayName: string | null;
  roleGlobal: Role;
  createdAt: string;
}

export interface BootstrapResult {
  organization: OrganizationInfo;
  team: TeamInfo;
  project: ProjectInfo;
  user: UserInfo;
  membership: { userId: string; teamId: string; role: Role };
  projectMember: { projectId: string; userId: string; role: Role };
  device?: DeviceInfo;
  token?: IssuedToken;
  created: {
    organization: boolean;
    team: boolean;
    project: boolean;
    user: boolean;
    membership: boolean;
    projectMember: boolean;
    device: boolean;
  };
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function strOrNull(value: unknown): string | null {
  return value == null ? null : String(value);
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function pgErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function parseSettings(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  }
  return {};
}

function rowToOrg(r: Record<string, unknown>): OrganizationInfo {
  return {
    id: String(r.id),
    name: String(r.name),
    slug: String(r.slug),
    createdAt: iso(r.created_at),
  };
}

function rowToTeam(r: Record<string, unknown>): TeamInfo {
  return {
    id: String(r.id),
    orgId: String(r.org_id),
    name: String(r.name),
    slug: String(r.slug),
  };
}

function rowToProject(r: Record<string, unknown>): ProjectInfo {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    name: String(r.name),
    slug: String(r.slug),
    settings: parseSettings(r.settings),
  };
}

function rowToUser(r: Record<string, unknown>): UserInfo {
  return {
    id: String(r.id),
    orgId: String(r.org_id),
    email: String(r.email),
    displayName: strOrNull(r.display_name),
    roleGlobal: String(r.role_global) as Role,
    createdAt: iso(r.created_at),
  };
}

function parseInput<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ProvisioningError(
      400,
      'validation',
      'validation',
      result.error.issues.map((i) => i.message).join('; '),
    );
  }
  return result.data;
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 200;
  return Math.min(1000, Math.max(1, Math.trunc(limit)));
}

/**
 * Bootstrap-admin provisioning service for organizations, teams, projects,
 * users, and idempotent initial environment seeding.
 */
export class ProvisioningService {
  constructor(
    private readonly pool: Pool,
    private readonly logger?: Logger,
  ) {}

  async createOrg(input: CreateOrgInput): Promise<OrganizationInfo> {
    const parsed = parseInput(CreateOrgSchema, input);
    const id = makeId('organization');
    try {
      const { rows } = await this.pool.query(
        `INSERT INTO organizations (id, name, slug)
         VALUES ($1, $2, $3)
         RETURNING id, name, slug, created_at`,
        [id, parsed.name, parsed.slug],
      );
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row) throw new Error('expected inserted organization row');
      this.logger?.info({ orgId: id, slug: parsed.slug }, 'organization created');
      return rowToOrg(row);
    } catch (err) {
      if (pgErrorCode(err) === '23505') {
        throw new ProvisioningError(
          409,
          'conflict',
          'duplicate_slug',
          `organization slug "${parsed.slug}" already exists`,
        );
      }
      throw err;
    }
  }

  async listOrgs(limit?: number): Promise<OrganizationInfo[]> {
    const { rows } = await this.pool.query(
      `SELECT id, name, slug, created_at
         FROM organizations
        ORDER BY created_at ASC, id ASC
        LIMIT $1`,
      [clampLimit(limit)],
    );
    return rows.map((r) => rowToOrg(r as Record<string, unknown>));
  }

  async createTeam(input: CreateTeamInput): Promise<TeamInfo> {
    const parsed = parseInput(CreateTeamSchema, input);
    const id = makeId('team');
    try {
      return await withTransaction(this.pool, async (client) => {
        const org = await client.query('SELECT 1 FROM organizations WHERE id = $1', [parsed.orgId]);
        if (org.rows.length === 0) {
          throw new ProvisioningError(
            404,
            'not_found',
            'org_not_found',
            `organization ${parsed.orgId} not found`,
          );
        }
        const { rows } = await client.query(
          `INSERT INTO teams (id, org_id, name, slug)
           VALUES ($1, $2, $3, $4)
           RETURNING id, org_id, name, slug`,
          [id, parsed.orgId, parsed.name, parsed.slug],
        );
        const row = rows[0] as Record<string, unknown> | undefined;
        if (!row) throw new Error('expected inserted team row');
        this.logger?.info({ teamId: id, orgId: parsed.orgId, slug: parsed.slug }, 'team created');
        return rowToTeam(row);
      });
    } catch (err) {
      if (err instanceof ProvisioningError) throw err;
      const code = pgErrorCode(err);
      if (code === '23505') {
        throw new ProvisioningError(
          409,
          'conflict',
          'duplicate_slug',
          `team slug "${parsed.slug}" already exists in organization ${parsed.orgId}`,
        );
      }
      if (code === '23503') {
        throw new ProvisioningError(
          404,
          'not_found',
          'org_not_found',
          `organization ${parsed.orgId} not found`,
        );
      }
      throw err;
    }
  }

  async listTeams(opts: { orgId?: string; limit?: number } = {}): Promise<TeamInfo[]> {
    const params: unknown[] = [];
    let where = '';
    if (opts.orgId) {
      params.push(opts.orgId);
      where = 'WHERE org_id = $1';
    }
    params.push(clampLimit(opts.limit));
    const { rows } = await this.pool.query(
      `SELECT id, org_id, name, slug
         FROM teams ${where}
        ORDER BY name ASC, id ASC
        LIMIT $${params.length}`,
      params,
    );
    return rows.map((r) => rowToTeam(r as Record<string, unknown>));
  }

  async createProject(input: CreateProjectInput, actor: Actor): Promise<ProjectInfo> {
    const parsed = parseInput(CreateProjectSchema, input);
    const id = makeId('project');
    try {
      return await withTransaction(this.pool, async (client) => {
        const team = await client.query('SELECT 1 FROM teams WHERE id = $1', [parsed.teamId]);
        if (team.rows.length === 0) {
          throw new ProvisioningError(
            404,
            'not_found',
            'team_not_found',
            `team ${parsed.teamId} not found`,
          );
        }
        const { rows } = await client.query(
          `INSERT INTO projects (id, team_id, name, slug, settings)
           VALUES ($1, $2, $3, $4, $5::jsonb)
           RETURNING id, team_id, name, slug, settings`,
          [id, parsed.teamId, parsed.name, parsed.slug, JSON.stringify(parsed.settings)],
        );
        const row = rows[0] as Record<string, unknown> | undefined;
        if (!row) throw new Error('expected inserted project row');
        const project = rowToProject(row);
        await recordAudit(clientExecutor(client), {
          projectId: project.id,
          actor,
          action: 'project.created',
          subject: `project:${project.id}`,
          afterHash: sha256(
            JSON.stringify({ id: project.id, teamId: project.teamId, slug: project.slug }),
          ),
        });
        this.logger?.info(
          { projectId: project.id, teamId: parsed.teamId, slug: parsed.slug },
          'project created',
        );
        return project;
      });
    } catch (err) {
      if (err instanceof ProvisioningError) throw err;
      const code = pgErrorCode(err);
      if (code === '23505') {
        throw new ProvisioningError(
          409,
          'conflict',
          'duplicate_slug',
          `project slug "${parsed.slug}" already exists in team ${parsed.teamId}`,
        );
      }
      if (code === '23503') {
        throw new ProvisioningError(
          404,
          'not_found',
          'team_not_found',
          `team ${parsed.teamId} not found`,
        );
      }
      throw err;
    }
  }

  async listProjects(opts: { teamId?: string; limit?: number } = {}): Promise<ProjectInfo[]> {
    const params: unknown[] = [];
    let where = '';
    if (opts.teamId) {
      params.push(opts.teamId);
      where = 'WHERE team_id = $1';
    }
    params.push(clampLimit(opts.limit));
    const { rows } = await this.pool.query(
      `SELECT id, team_id, name, slug, settings
         FROM projects ${where}
        ORDER BY name ASC, id ASC
        LIMIT $${params.length}`,
      params,
    );
    return rows.map((r) => rowToProject(r as Record<string, unknown>));
  }

  async createUser(input: CreateUserInput): Promise<UserInfo> {
    const parsed = parseInput(CreateUserSchema, input);
    const id = makeId('user');
    try {
      return await withTransaction(this.pool, async (client) => {
        const org = await client.query('SELECT 1 FROM organizations WHERE id = $1', [parsed.orgId]);
        if (org.rows.length === 0) {
          throw new ProvisioningError(
            404,
            'not_found',
            'org_not_found',
            `organization ${parsed.orgId} not found`,
          );
        }
        const { rows } = await client.query(
          `INSERT INTO users (id, org_id, email, display_name, role_global)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, org_id, email, display_name, role_global, created_at`,
          [id, parsed.orgId, parsed.email, parsed.displayName ?? null, parsed.roleGlobal],
        );
        const row = rows[0] as Record<string, unknown> | undefined;
        if (!row) throw new Error('expected inserted user row');
        this.logger?.info({ userId: id, orgId: parsed.orgId }, 'user created');
        return rowToUser(row);
      });
    } catch (err) {
      if (err instanceof ProvisioningError) throw err;
      const code = pgErrorCode(err);
      if (code === '23503') {
        throw new ProvisioningError(
          404,
          'not_found',
          'org_not_found',
          `organization ${parsed.orgId} not found`,
        );
      }
      if (code === '23505') {
        throw new ProvisioningError(409, 'conflict', 'conflict', 'user already exists');
      }
      throw err;
    }
  }

  async listUsers(opts: { orgId?: string; limit?: number } = {}): Promise<UserInfo[]> {
    const params: unknown[] = [];
    let where = '';
    if (opts.orgId) {
      params.push(opts.orgId);
      where = 'WHERE org_id = $1';
    }
    params.push(clampLimit(opts.limit));
    const { rows } = await this.pool.query(
      `SELECT id, org_id, email, display_name, role_global, created_at
         FROM users ${where}
        ORDER BY created_at ASC, id ASC
        LIMIT $${params.length}`,
      params,
    );
    return rows.map((r) => rowToUser(r as Record<string, unknown>));
  }

  /**
   * Idempotently seed an org, team, project, user, team membership,
   * project membership, optional device, and optional project API token.
   */
  async bootstrap(
    input: BootstrapInput = {},
    authService = new AuthService(this.pool, undefined, this.logger),
    actor: Actor = { system: 'weft-admin' },
  ): Promise<BootstrapResult> {
    const parsed = parseInput(BootstrapSchema, input);
    const roleGlobal: Role = parsed.roleGlobal ?? parsed.role;
    const seedDevice =
      parsed.withDevice ||
      parsed.deviceId !== undefined ||
      parsed.hostname !== undefined ||
      parsed.os !== undefined;

    const seeded = await withTransaction(this.pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `bootstrap:${parsed.orgSlug}`,
      ]);

      const orgRes = await this.ensureOrg(client, parsed.orgName, parsed.orgSlug);
      const teamRes = await this.ensureTeam(
        client,
        orgRes.organization.id,
        parsed.teamName,
        parsed.teamSlug,
      );
      const projRes = await this.ensureProject(
        client,
        teamRes.team.id,
        parsed.projectName,
        parsed.projectSlug,
        actor,
      );
      const userRes = await this.ensureUser(
        client,
        orgRes.organization.id,
        parsed.email,
        parsed.displayName,
        roleGlobal,
      );
      const membershipCreated = await this.ensureTeamMembership(
        client,
        userRes.user.id,
        teamRes.team.id,
        parsed.role,
      );
      const projectMemberCreated = await this.ensureProjectMember(
        client,
        projRes.project.id,
        userRes.user.id,
        parsed.role,
        actor,
      );

      let deviceRes: { device: DeviceInfo; created: boolean } | undefined;
      if (seedDevice) {
        deviceRes = await this.ensureDevice(client, {
          projectId: projRes.project.id,
          userId: userRes.user.id,
          ...(parsed.deviceId !== undefined ? { deviceId: parsed.deviceId } : {}),
          ...(parsed.hostname !== undefined ? { hostname: parsed.hostname } : {}),
          ...(parsed.os !== undefined ? { os: parsed.os } : {}),
          actor,
        });
      }

      return {
        organization: orgRes.organization,
        team: teamRes.team,
        project: projRes.project,
        user: userRes.user,
        membership: { userId: userRes.user.id, teamId: teamRes.team.id, role: parsed.role },
        projectMember: {
          projectId: projRes.project.id,
          userId: userRes.user.id,
          role: parsed.role,
        },
        ...(deviceRes ? { device: deviceRes.device } : {}),
        created: {
          organization: orgRes.created,
          team: teamRes.created,
          project: projRes.created,
          user: userRes.created,
          membership: membershipCreated,
          projectMember: projectMemberCreated,
          device: deviceRes?.created ?? false,
        },
      };
    });

    if (!parsed.issueToken) return seeded;

    const token = await authService.issueToken({
      projectId: seeded.project.id,
      ...(seeded.device ? { deviceId: seeded.device.id } : { userId: seeded.user.id }),
      role: parsed.role,
      name: parsed.tokenName ?? 'bootstrap',
      ...(parsed.expiresInDays !== undefined ? { expiresInDays: parsed.expiresInDays } : {}),
      actor,
    });
    return { ...seeded, token };
  }

  private async ensureOrg(
    client: Client,
    name: string,
    slug: string,
  ): Promise<{ organization: OrganizationInfo; created: boolean }> {
    const inserted = await client.query(
      `INSERT INTO organizations (id, name, slug)
       VALUES ($1, $2, $3)
       ON CONFLICT (slug) DO NOTHING
       RETURNING id, name, slug, created_at`,
      [makeId('organization'), name, slug],
    );
    if (inserted.rows[0]) {
      return { organization: rowToOrg(inserted.rows[0] as Record<string, unknown>), created: true };
    }
    const existing = await client.query(
      'SELECT id, name, slug, created_at FROM organizations WHERE slug = $1',
      [slug],
    );
    return { organization: rowToOrg(existing.rows[0] as Record<string, unknown>), created: false };
  }

  private async ensureTeam(
    client: Client,
    orgId: string,
    name: string,
    slug: string,
  ): Promise<{ team: TeamInfo; created: boolean }> {
    const inserted = await client.query(
      `INSERT INTO teams (id, org_id, name, slug)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id, slug) DO NOTHING
       RETURNING id, org_id, name, slug`,
      [makeId('team'), orgId, name, slug],
    );
    if (inserted.rows[0]) {
      return { team: rowToTeam(inserted.rows[0] as Record<string, unknown>), created: true };
    }
    const existing = await client.query(
      'SELECT id, org_id, name, slug FROM teams WHERE org_id = $1 AND slug = $2',
      [orgId, slug],
    );
    return { team: rowToTeam(existing.rows[0] as Record<string, unknown>), created: false };
  }

  private async ensureProject(
    client: Client,
    teamId: string,
    name: string,
    slug: string,
    actor: Actor,
  ): Promise<{ project: ProjectInfo; created: boolean }> {
    const inserted = await client.query(
      `INSERT INTO projects (id, team_id, name, slug, settings)
       VALUES ($1, $2, $3, $4, '{}'::jsonb)
       ON CONFLICT (team_id, slug) DO NOTHING
       RETURNING id, team_id, name, slug, settings`,
      [makeId('project'), teamId, name, slug],
    );
    if (inserted.rows[0]) {
      const project = rowToProject(inserted.rows[0] as Record<string, unknown>);
      await recordAudit(clientExecutor(client), {
        projectId: project.id,
        actor,
        action: 'project.created',
        subject: `project:${project.id}`,
        afterHash: sha256(
          JSON.stringify({ id: project.id, teamId: project.teamId, slug: project.slug }),
        ),
      });
      return { project, created: true };
    }
    const existing = await client.query(
      'SELECT id, team_id, name, slug, settings FROM projects WHERE team_id = $1 AND slug = $2',
      [teamId, slug],
    );
    return { project: rowToProject(existing.rows[0] as Record<string, unknown>), created: false };
  }

  private async ensureUser(
    client: Client,
    orgId: string,
    email: string,
    displayName: string,
    roleGlobal: Role,
  ): Promise<{ user: UserInfo; created: boolean }> {
    const existing = await client.query(
      `SELECT id, org_id, email, display_name, role_global, created_at
         FROM users
        WHERE org_id = $1 AND email = $2
        ORDER BY created_at ASC, id ASC
        LIMIT 1`,
      [orgId, email],
    );
    if (existing.rows[0]) {
      return { user: rowToUser(existing.rows[0] as Record<string, unknown>), created: false };
    }
    const inserted = await client.query(
      `INSERT INTO users (id, org_id, email, display_name, role_global)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, org_id, email, display_name, role_global, created_at`,
      [makeId('user'), orgId, email, displayName, roleGlobal],
    );
    return { user: rowToUser(inserted.rows[0] as Record<string, unknown>), created: true };
  }

  private async ensureTeamMembership(
    client: Client,
    userId: string,
    teamId: string,
    role: Role,
  ): Promise<boolean> {
    const existing = await client.query(
      'SELECT role FROM memberships WHERE user_id = $1 AND team_id = $2',
      [userId, teamId],
    );
    if (existing.rows.length === 0) {
      await client.query('INSERT INTO memberships (user_id, team_id, role) VALUES ($1, $2, $3)', [
        userId,
        teamId,
        role,
      ]);
      return true;
    }
    if (String(existing.rows[0]?.role) !== role) {
      await client.query('UPDATE memberships SET role = $3 WHERE user_id = $1 AND team_id = $2', [
        userId,
        teamId,
        role,
      ]);
    }
    return false;
  }

  private async ensureProjectMember(
    client: Client,
    projectId: string,
    userId: string,
    role: Role,
    actor: Actor,
  ): Promise<boolean> {
    const existing = await client.query(
      'SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2',
      [projectId, userId],
    );
    if (existing.rows.length === 0) {
      await client.query(
        'INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, $3)',
        [projectId, userId, role],
      );
      await recordAudit(clientExecutor(client), {
        projectId,
        actor,
        action: 'member.added',
        subject: `member:${userId}`,
        afterHash: sha256(role),
      });
      return true;
    }
    const before = String(existing.rows[0]?.role) as Role;
    if (before !== role) {
      await client.query(
        'UPDATE project_members SET role = $3 WHERE project_id = $1 AND user_id = $2',
        [projectId, userId, role],
      );
      await recordAudit(clientExecutor(client), {
        projectId,
        actor,
        action: 'member.role_changed',
        subject: `member:${userId}`,
        beforeHash: sha256(before),
        afterHash: sha256(role),
      });
    }
    return false;
  }

  private async ensureDevice(
    client: Client,
    opts: {
      projectId: string;
      userId: string;
      deviceId?: string;
      hostname?: string;
      os?: string;
      actor: Actor;
    },
  ): Promise<{ device: DeviceInfo; created: boolean }> {
    if (opts.deviceId) {
      const existing = await client.query(
        'SELECT id, user_id, hostname, os FROM devices WHERE id = $1',
        [opts.deviceId],
      );
      if (existing.rows[0]) {
        const row = existing.rows[0] as Record<string, unknown>;
        const existingOwner = strOrNull(row.user_id);
        if (existingOwner && existingOwner !== opts.userId) {
          throw new ProvisioningError(
            409,
            'conflict',
            'device_owner_mismatch',
            `device ${opts.deviceId} belongs to a different user`,
          );
        }
        const updated = await client.query(
          `UPDATE devices
              SET user_id = COALESCE(user_id, $2),
                  hostname = COALESCE($3, hostname),
                  os = COALESCE($4, os),
                  last_seen = now()
            WHERE id = $1
            RETURNING id, user_id, hostname, os`,
          [opts.deviceId, opts.userId, opts.hostname ?? null, opts.os ?? null],
        );
        const urow = updated.rows[0] as Record<string, unknown>;
        return {
          device: {
            id: String(urow.id),
            userId: strOrNull(urow.user_id),
            hostname: strOrNull(urow.hostname),
            os: strOrNull(urow.os),
          },
          created: false,
        };
      }
      const inserted = await client.query(
        `INSERT INTO devices (id, user_id, hostname, os, last_seen)
         VALUES ($1, $2, $3, $4, now())
         RETURNING id, user_id, hostname, os`,
        [opts.deviceId, opts.userId, opts.hostname ?? null, opts.os ?? null],
      );
      const irow = inserted.rows[0] as Record<string, unknown>;
      await recordAudit(clientExecutor(client), {
        projectId: opts.projectId,
        actor: opts.actor,
        action: 'device.registered',
        subject: `device:${opts.deviceId}`,
      });
      return {
        device: {
          id: String(irow.id),
          userId: strOrNull(irow.user_id),
          hostname: strOrNull(irow.hostname),
          os: strOrNull(irow.os),
        },
        created: true,
      };
    }

    const existing = await client.query(
      `SELECT id, user_id, hostname, os
         FROM devices
        WHERE user_id = $1 AND hostname IS NOT DISTINCT FROM $2
        ORDER BY id ASC
        LIMIT 1`,
      [opts.userId, opts.hostname ?? null],
    );
    if (existing.rows[0]) {
      const row = existing.rows[0] as Record<string, unknown>;
      const updated = await client.query(
        `UPDATE devices
            SET os = COALESCE($2, os),
                last_seen = now()
          WHERE id = $1
          RETURNING id, user_id, hostname, os`,
        [String(row.id), opts.os ?? null],
      );
      const urow = updated.rows[0] as Record<string, unknown>;
      return {
        device: {
          id: String(urow.id),
          userId: strOrNull(urow.user_id),
          hostname: strOrNull(urow.hostname),
          os: strOrNull(urow.os),
        },
        created: false,
      };
    }

    const id = makeId('device');
    const inserted = await client.query(
      `INSERT INTO devices (id, user_id, hostname, os, last_seen)
       VALUES ($1, $2, $3, $4, now())
       RETURNING id, user_id, hostname, os`,
      [id, opts.userId, opts.hostname ?? null, opts.os ?? null],
    );
    const irow = inserted.rows[0] as Record<string, unknown>;
    await recordAudit(clientExecutor(client), {
      projectId: opts.projectId,
      actor: opts.actor,
      action: 'device.registered',
      subject: `device:${id}`,
    });
    return {
      device: {
        id: String(irow.id),
        userId: strOrNull(irow.user_id),
        hostname: strOrNull(irow.hostname),
        os: strOrNull(irow.os),
      },
      created: true,
    };
  }
}
