import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerStaticUi, resolveUiDistDir } from './ui-static.js';

let rootDir: string;
let uiDir: string;
let outsideDir: string;
let app: FastifyInstance;

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'weft-ui-static-'));
  uiDir = join(rootDir, 'ui-dist');
  outsideDir = join(rootDir, 'outside');
  mkdirSync(join(uiDir, 'assets'), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><html><body>Weft UI</body></html>');
  writeFileSync(join(uiDir, 'favicon.ico'), Buffer.from([0, 0, 1, 0]));
  writeFileSync(join(uiDir, 'assets', 'app-Ab12Cd34.js'), 'console.log("weft");');
  writeFileSync(join(uiDir, 'assets', 'style-Ef56Gh78.css'), 'body{color:#fff;}');
  writeFileSync(join(uiDir, 'assets', 'logo.svg'), '<svg></svg>');
  writeFileSync(join(outsideDir, 'secret.txt'), 'TOP_SECRET');
  app = Fastify({ logger: false });
});

afterEach(async () => {
  await app.close();
  delete process.env.WEFT_UI_DIR;
  rmSync(rootDir, { recursive: true, force: true });
});

describe('resolveUiDistDir', () => {
  it('resolves a valid explicit directory containing index.html', () => {
    expect(resolveUiDistDir(uiDir)).toBe(uiDir);
  });

  it('returns null when explicit directory is missing, empty, or lacks index.html', () => {
    expect(resolveUiDistDir(join(rootDir, 'missing'))).toBeNull();
    expect(resolveUiDistDir('')).toBeNull();
    const emptyDir = join(rootDir, 'empty');
    mkdirSync(emptyDir);
    expect(resolveUiDistDir(emptyDir)).toBeNull();
  });

  it('respects WEFT_UI_DIR when explicitDir is omitted', () => {
    process.env.WEFT_UI_DIR = uiDir;
    expect(resolveUiDistDir()).toBe(uiDir);

    process.env.WEFT_UI_DIR = join(rootDir, 'nope');
    expect(resolveUiDistDir()).toBeNull();
  });
});

describe('registerStaticUi', () => {
  it('serves root index.html and static assets with proper Content-Type and Cache-Control', async () => {
    registerStaticUi(app, uiDir);

    const rootRes = await app.inject({ method: 'GET', url: '/' });
    expect(rootRes.statusCode).toBe(200);
    expect(rootRes.headers['content-type']).toContain('text/html');
    expect(rootRes.headers['cache-control']).toBe('no-cache');
    expect(rootRes.headers['x-content-type-options']).toBe('nosniff');
    expect(rootRes.body).toContain('Weft UI');

    const jsRes = await app.inject({ method: 'GET', url: '/assets/app-Ab12Cd34.js?v=1' });
    expect(jsRes.statusCode).toBe(200);
    expect(jsRes.headers['content-type']).toContain('javascript');
    expect(jsRes.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(jsRes.body).toBe('console.log("weft");');

    const cssRes = await app.inject({ method: 'GET', url: '/assets/style-Ef56Gh78.css' });
    expect(cssRes.statusCode).toBe(200);
    expect(cssRes.headers['content-type']).toContain('text/css');
    expect(cssRes.headers['cache-control']).toBe('public, max-age=31536000, immutable');

    const svgRes = await app.inject({ method: 'GET', url: '/assets/logo.svg' });
    expect(svgRes.statusCode).toBe(200);
    expect(svgRes.headers['content-type']).toContain('image/svg+xml');

    const icoRes = await app.inject({ method: 'GET', url: '/favicon.ico' });
    expect(icoRes.statusCode).toBe(200);
    expect(icoRes.headers['content-type']).toBe('image/x-icon');
    expect(icoRes.headers['cache-control']).toBe('public, max-age=3600');
  });

  it('serves SPA index.html fallback for client routes and 404 for missing assets', async () => {
    registerStaticUi(app, uiDir);

    const spaRes = await app.inject({ method: 'GET', url: '/tasks/task_01ABC' });
    expect(spaRes.statusCode).toBe(200);
    expect(spaRes.headers['content-type']).toContain('text/html');
    expect(spaRes.headers['cache-control']).toBe('no-cache');
    expect(spaRes.body).toContain('Weft UI');

    const missingAsset = await app.inject({ method: 'GET', url: '/assets/missing-123.js' });
    expect(missingAsset.statusCode).toBe(404);
  });

  it('never shadows /healthz or /v1/* routes and returns 404 for unknown API paths', async () => {
    app.get('/healthz', async () => ({ ok: true }));
    app.get('/v1/bootstrap', async () => ({ mode: 'solo' }));
    registerStaticUi(app, uiDir);

    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true });

    const bootstrap = await app.inject({ method: 'GET', url: '/v1/bootstrap' });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json()).toEqual({ mode: 'solo' });

    const unknownApi = await app.inject({ method: 'GET', url: '/v1/nonexistent' });
    expect(unknownApi.statusCode).toBe(404);
    expect(unknownApi.json()).toEqual({ error: 'not_found' });

    const encodedApi = await app.inject({ method: 'GET', url: '/%761/missing' });
    expect(encodedApi.statusCode).toBe(404);
    expect(encodedApi.json()).toEqual({ error: 'not_found' });

    const encodedHealth = await app.inject({ method: 'GET', url: '/%68ealthz/missing' });
    expect(encodedHealth.statusCode).toBe(404);
    expect(encodedHealth.json()).toEqual({ error: 'not_found' });
  });

  it('blocks path traversal, encoded traversal, null bytes, and symlink escapes', async () => {
    try {
      symlinkSync(join(outsideDir, 'secret.txt'), join(uiDir, 'leak.txt'));
    } catch {
      /* symlinks may require developer mode on Windows; test traversal cases regardless */
    }
    registerStaticUi(app, uiDir);

    // Encoded-slash, double-encoded, backslash traversal, and null-byte payloads
    // reach the Fastify handler uncollapsed and must be rejected with 403.
    const mustBlock = [
      '/assets%2f..%2f..%2foutside%2fsecret.txt',
      '/%252e%252e/outside/secret.txt',
      '/..%5coutside%5csecret.txt',
      '/index.html%00.js',
    ];
    for (const url of mustBlock) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(403);
      expect(res.body).not.toContain('TOP_SECRET');
    }

    // light-my-request resolves unescaped dot segments via WHATWG URL before the
    // request reaches Fastify (e.g. /../outside/secret.txt -> /outside/secret.txt),
    // which must return 404 (not HTML or secret file content); raw handlers still 403.
    const normalizedTraversal = [
      '/../outside/secret.txt',
      '/assets/../../outside/secret.txt',
      '/%2e%2e/outside/secret.txt',
    ];
    for (const url of normalizedTraversal) {
      const res = await app.inject({ method: 'GET', url });
      expect([403, 404]).toContain(res.statusCode);
      expect(res.body).not.toContain('TOP_SECRET');
    }

    const leak = await app.inject({ method: 'GET', url: '/leak.txt' });
    expect(leak.body).not.toContain('TOP_SECRET');
  });
});
