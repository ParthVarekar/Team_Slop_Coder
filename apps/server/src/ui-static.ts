import { existsSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

const STATIC_ASSET_EXTENSIONS = new Set(Object.keys(MIME_TYPES));
const FINGERPRINTED_RE = /(?:^|\/)[^/]+[.-][a-f0-9]{8,}\.[^.]+$/i;

function isApiOrHealthPath(pathname: string): boolean {
  return pathname === '/v1' || pathname.startsWith('/v1/') || pathname === '/healthz';
}

function contentTypeFor(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function cacheControlFor(relPath: string): string {
  if (relPath === 'index.html') return 'no-cache';
  if (relPath.startsWith('assets/') || FINGERPRINTED_RE.test(relPath)) {
    return 'public, max-age=31536000, immutable';
  }
  return 'public, max-age=3600';
}

function isInsideRoot(candidate: string, rootDir: string): boolean {
  return candidate === rootDir || candidate.startsWith(rootDir + sep);
}

/**
 * Validate and resolve an explicitly configured static UI directory.
 * Throws when the path does not exist, is not a directory, or lacks index.html.
 */
export function resolveUiDir(uiDir: string): string {
  const resolved = resolve(uiDir);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error(`UI directory does not exist or is not a directory: ${resolved}`);
  }
  const realRoot = realpathSync(resolved);
  const indexPath = join(realRoot, 'index.html');
  if (!existsSync(indexPath) || !statSync(indexPath).isFile()) {
    throw new Error(`UI directory is missing index.html: ${realRoot}`);
  }
  return realRoot;
}

/**
 * Register optional static UI asset serving and SPA fallback on Fastify.
 * Never shadows `/v1/*` or `/healthz` and enforces strict path-traversal
 * and symlink-containment checks inside `uiDir`.
 */
export function registerStaticUi(app: FastifyInstance, uiDir: string): void {
  const realRoot = resolveUiDir(uiDir);
  const indexPath = join(realRoot, 'index.html');

  const serveFile = async (
    reply: FastifyReply,
    filePath: string,
    relPath: string,
  ): Promise<FastifyReply> => {
    const body = await readFile(filePath);
    return reply
      .code(200)
      .header('Content-Type', contentTypeFor(filePath))
      .header('Cache-Control', cacheControlFor(relPath))
      .header('X-Content-Type-Options', 'nosniff')
      .send(body);
  };

  const handler = async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    const rawUrl = req.url;
    const qIndex = rawUrl.indexOf('?');
    const rawPath = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);

    if (isApiOrHealthPath(rawPath)) {
      return reply.code(404).send({
        message: `Route ${req.method}:${rawUrl} not found`,
        error: 'Not Found',
        statusCode: 404,
      });
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      return reply.code(400).send({ error: 'bad_request', message: 'invalid URI path' });
    }
    if (decodedPath.includes('\0')) {
      return reply.code(400).send({ error: 'bad_request', message: 'invalid URI path' });
    }
    if (isApiOrHealthPath(decodedPath)) {
      return reply.code(404).send({
        message: `Route ${req.method}:${rawUrl} not found`,
        error: 'Not Found',
        statusCode: 404,
      });
    }

    const segments = decodedPath.split(/[\\/]/);
    if (segments.some((seg) => seg === '..')) {
      return reply.code(403).send({ error: 'forbidden', message: 'path traversal denied' });
    }

    const normalized = decodedPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const relPath = normalized === '' ? 'index.html' : normalized;
    const candidate = resolve(realRoot, relPath);
    if (!isInsideRoot(candidate, realRoot)) {
      return reply.code(403).send({ error: 'forbidden', message: 'path traversal denied' });
    }

    let realCandidate: string | null = null;
    try {
      realCandidate = realpathSync(candidate);
    } catch {
      realCandidate = null;
    }

    if (realCandidate !== null) {
      if (!isInsideRoot(realCandidate, realRoot)) {
        return reply.code(403).send({ error: 'forbidden', message: 'path traversal denied' });
      }
      try {
        const stat = statSync(realCandidate);
        if (stat.isFile()) {
          return serveFile(reply, realCandidate, relPath);
        }
      } catch {
        /* fall through to SPA or 404 */
      }
    }

    const ext = extname(relPath).toLowerCase();
    if (
      relPath === 'index.html' ||
      relPath.startsWith('assets/') ||
      STATIC_ASSET_EXTENSIONS.has(ext)
    ) {
      return reply.code(404).send({ error: 'not_found', message: 'asset not found' });
    }

    return serveFile(reply, indexPath, 'index.html');
  };

  app.get('/', handler);
  app.get('/*', handler);
}
