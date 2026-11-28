import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { parseArgs, resolveConfig } from './cli.js';
import { loadServerConfig } from './config.js';
import { registerStaticUi, resolveUiDir } from './ui-static.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'weft-ui-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeUiDist(): { uiDir: string; outsideDir: string } {
  const base = makeTempDir();
  const uiDir = join(base, 'ui-dist');
  const outsideDir = join(base, 'outside');
  mkdirSync(join(uiDir, 'assets'), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><html><body>Weft UI</body></html>');
  writeFileSync(join(uiDir, 'assets', 'app-deadbeef.js'), 'console.log("weft");');
  writeFileSync(join(uiDir, 'styles.css'), 'body { color: #fff; }');
  writeFileSync(join(uiDir, 'logo.svg'), '<svg></svg>');
  writeFileSync(join(outsideDir, 'secret.txt'), 'TOP_SECRET_VALUE');
  return { uiDir, outsideDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop() as string;
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      /* best-effort cleanup */
    }
  }
});

describe('server static UI config and resolution', () => {
  it('leaves uiDir undefined by default and maps WEFT_SERVER_UI_DIR', () => {
    const disabled = loadServerConfig({
      env: { WEFT_DATABASE_URL: 'postgres://localhost/weft' },
    });
    expect(disabled.uiDir).toBeUndefined();

    const empty = loadServerConfig({
      env: { WEFT_DATABASE_URL: 'postgres://localhost/weft', WEFT_SERVER_UI_DIR: '   ' },
    });
    expect(empty.uiDir).toBeUndefined();

    const enabled = loadServerConfig({
      env: { WEFT_DATABASE_URL: 'postgres://localhost/weft', WEFT_SERVER_UI_DIR: '/srv/weft-ui' },
    });
    expect(enabled.uiDir).toBe('/srv/weft-ui');
  });

  it('parses --ui-dir and bootstrap flags in cli', () => {
    const parsed = parseArgs([
      'bootstrap',
      '--database-url',
      'postgres://localhost/weft',
      '--ui-dir',
      './apps/ui/dist',
      '--org-slug',
      'acme',
      '--issue-token',
      '--hostname',
      'devbox',
    ]);
    expect(parsed.command).toBe('bootstrap');
    expect(parsed.flags['ui-dir']).toBe('./apps/ui/dist');
    expect(parsed.flags['org-slug']).toBe('acme');
    expect(parsed.flags['issue-token']).toBe('true');

    const cfg = resolveConfig(parsed.flags);
    expect(cfg.uiDir).toBe('./apps/ui/dist');
    expect(cfg.databaseUrl).toBe('postgres://localhost/weft');
  });

  it('handles BOOLEAN_FLAGS and --flag=value syntax in parseArgs without swallowing positionals', () => {
    const parsed = parseArgs([
      'bootstrap',
      '--with-device',
      'pos-after-device',
      '--help',
      'pos-after-help',
      '--ui-dir=./apps/ui/dist',
      '--port=8080',
    ]);
    expect(parsed.command).toBe('bootstrap');
    expect(parsed.flags['with-device']).toBe('true');
    expect(parsed.flags.help).toBe('true');
    expect(parsed.flags['ui-dir']).toBe('./apps/ui/dist');
    expect(parsed.flags.port).toBe('8080');
    expect(parsed.positionals).toEqual(['pos-after-device', 'pos-after-help']);
  });

  it('parses bare, space-separated, and equals forms of --issue-token', () => {
    const bareEnd = parseArgs(['bootstrap', '--database-url', 'postgres://db', '--issue-token']);
    expect(bareEnd.flags['issue-token']).toBe('true');
    expect(bareEnd.positionals).toEqual([]);

    const bareBeforeFlag = parseArgs(['bootstrap', '--issue-token', '--with-device']);
    expect(bareBeforeFlag.flags['issue-token']).toBe('true');
    expect(bareBeforeFlag.flags['with-device']).toBe('true');
    expect(bareBeforeFlag.positionals).toEqual([]);

    const bareBeforeShortFlag = parseArgs(['bootstrap', '--issue-token', '-h']);
    expect(bareBeforeShortFlag.flags['issue-token']).toBe('true');
    expect(bareBeforeShortFlag.positionals).toEqual(['-h']);

    const spaced = parseArgs([
      'bootstrap',
      '--with-device',
      '--issue-token',
      'my-dev',
      '--expires-in-days',
      '90',
    ]);
    expect(spaced.flags['with-device']).toBe('true');
    expect(spaced.flags['issue-token']).toBe('my-dev');
    expect(spaced.flags['expires-in-days']).toBe('90');
    expect(spaced.positionals).toEqual([]);

    const equals = parseArgs(['bootstrap', '--issue-token=my-dev', '--database-url=postgres://db']);
    expect(equals.flags['issue-token']).toBe('my-dev');
    expect(equals.flags['database-url']).toBe('postgres://db');
    expect(equals.positionals).toEqual([]);
  });

  it('validates UI directory existence and index.html presence', () => {
    const { uiDir, outsideDir } = makeUiDist();
    expect(resolveUiDir(uiDir)).toBeTruthy();

    expect(() => resolveUiDir(join(outsideDir, 'missing-dir'))).toThrow(/does not exist/);
    expect(() => resolveUiDir(join(outsideDir, 'secret.txt'))).toThrow(/not a directory/);
    expect(() => resolveUiDir(outsideDir)).toThrow(/missing index\.html/);
  });
});

describe('registerStaticUi', () => {
  it('does not expose UI routes unless registered', async () => {
    const app = Fastify();
    app.get('/healthz', async () => ({ ok: true }));
    const root = await app.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(404);
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    await app.close();
  });

  it('serves static assets, SPA fallback, and never shadows /v1/* or /healthz', async () => {
    const { uiDir } = makeUiDist();
    const app = Fastify();
    app.get('/healthz', async () => ({ ok: true, role: 'team-server' }));
    app.get('/v1/tasks', async () => ({ tasks: [] }));
    registerStaticUi(app, uiDir);

    const index = await app.inject({ method: 'GET', url: '/' });
    expect(index.statusCode).toBe(200);
    expect(index.headers['content-type']).toContain('text/html');
    expect(index.headers['cache-control']).toBe('no-cache');
    expect(index.headers['x-content-type-options']).toBe('nosniff');
    expect(index.body).toContain('Weft UI');

    const asset = await app.inject({ method: 'GET', url: '/assets/app-deadbeef.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toContain('application/javascript');
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(asset.body).toBe('console.log("weft");');

    const css = await app.inject({ method: 'GET', url: '/styles.css' });
    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');
    expect(css.headers['cache-control']).toBe('public, max-age=3600');

    const svg = await app.inject({ method: 'GET', url: '/logo.svg' });
    expect(svg.statusCode).toBe(200);
    expect(svg.headers['content-type']).toContain('image/svg+xml');

    // SPA client-side routes fall back to index.html
    const spa = await app.inject({ method: 'GET', url: '/tasks/task_123?tab=comments' });
    expect(spa.statusCode).toBe(200);
    expect(spa.headers['content-type']).toContain('text/html');
    expect(spa.body).toContain('Weft UI');

    // Missing assets do not silently return HTML
    const missingAsset = await app.inject({ method: 'GET', url: '/assets/missing.js' });
    expect(missingAsset.statusCode).toBe(404);

    // Non-GET methods are rejected
    const postRoot = await app.inject({ method: 'POST', url: '/' });
    expect(postRoot.statusCode).toBe(404);

    // /healthz and /v1/* are never shadowed
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true, role: 'team-server' });

    const api = await app.inject({ method: 'GET', url: '/v1/tasks' });
    expect(api.statusCode).toBe(200);
    expect(api.json()).toEqual({ tasks: [] });

    const missingApi = await app.inject({ method: 'GET', url: '/v1/does-not-exist' });
    expect(missingApi.statusCode).toBe(404);
    expect(missingApi.body).not.toContain('Weft UI');

    const encodedApi = await app.inject({ method: 'GET', url: '/%761/does-not-exist' });
    expect(encodedApi.statusCode).toBe(404);

    await app.close();
  });

  it('blocks path traversal, malformed URIs, and symlink escapes', async () => {
    const { uiDir, outsideDir } = makeUiDist();
    const app = Fastify();
    registerStaticUi(app, uiDir);

    for (const url of [
      '/../outside/secret.txt',
      '/%2e%2e/outside/secret.txt',
      '/assets/../../outside/secret.txt',
      '/assets%2f..%2f..%2foutside%2fsecret.txt',
      '/..\\outside\\secret.txt',
    ]) {
      const res = await app.inject({ method: 'GET', url });
      expect([400, 403, 404]).toContain(res.statusCode);
      expect(res.body).not.toContain('TOP_SECRET_VALUE');
    }

    const badUri = await app.inject({ method: 'GET', url: '/%E0%A4%A' });
    expect(badUri.statusCode).toBe(400);

    const nullByte = await app.inject({ method: 'GET', url: '/index.html%00.js' });
    expect(nullByte.statusCode).toBe(400);

    // Directory symlink escape check (junctions work on Windows without elevation)
    const escapeLink = join(uiDir, 'escape');
    let linkCreated = false;
    try {
      symlinkSync(outsideDir, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');
      linkCreated = true;
    } catch {
      /* environment prohibits symlinks */
    }
    if (linkCreated) {
      const escaped = await app.inject({ method: 'GET', url: '/escape/secret.txt' });
      expect(escaped.statusCode).toBe(403);
      expect(escaped.body).not.toContain('TOP_SECRET_VALUE');
    }

    await app.close();
  });
});
