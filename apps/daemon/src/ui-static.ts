import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const CONTENT_TYPES: Record<string, string> = {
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
  '.eot': 'application/vnd.ms-fontobject',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

const ASSET_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.map',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.txt',
  '.wasm',
]);

const HASHED_ASSET_PATTERN = /-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/i;

function isValidUiDistDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory() && existsSync(join(dir, 'index.html'));
  } catch {
    return false;
  }
}

/**
 * Resolve the static UI build directory. Checks `explicitDir` (or `WEFT_UI_DIR`
 * when omitted), then auto-discovers `ui-dist` adjacent to daemon `dist` (in
 * packaged tarballs) or `../../ui/dist` in the monorepo. Returns `null` when no
 * built UI directory containing `index.html` is found.
 */
export function resolveUiDistDir(explicitDir?: string): string | null {
  if (explicitDir !== undefined) {
    const trimmed = explicitDir.trim();
    if (!trimmed) return null;
    const candidate = resolve(trimmed);
    return isValidUiDistDir(candidate) ? candidate : null;
  }

  const envDir = process.env.WEFT_UI_DIR?.trim();
  if (envDir) {
    const candidate = resolve(envDir);
    return isValidUiDistDir(candidate) ? candidate : null;
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '..', 'ui-dist'),
    resolve(here, 'ui-dist'),
    resolve(here, '..', '..', 'ui', 'dist'),
  ];
  for (const candidate of candidates) {
    if (isValidUiDistDir(candidate)) return candidate;
  }
  return null;
}

function isApiPath(pathname: string): boolean {
  return (
    pathname === '/healthz' ||
    pathname.startsWith('/healthz/') ||
    pathname === '/v1' ||
    pathname.startsWith('/v1/')
  );
}

function isWithinDir(rootDir: string, targetPath: string): boolean {
  const rel = relative(rootDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function decodeRequestPath(rawPath: string): { ok: true; decoded: string } | { ok: false } {
  if (rawPath.includes('\0') || rawPath.includes('\\')) return { ok: false };
  try {
    const once = decodeURIComponent(rawPath);
    if (once.includes('\0') || once.includes('\\')) return { ok: false };
    // Check a second decode pass to reject double-encoded traversal (%252e%252e).
    let twice = once;
    try {
      twice = decodeURIComponent(once);
    } catch {
      /* single decode was already valid; ignore non-percent sequences on pass 2 */
    }
    if (
      hasTraversalSegment(rawPath) ||
      hasTraversalSegment(once) ||
      hasTraversalSegment(twice) ||
      twice.includes('\\') ||
      twice.includes('\0')
    ) {
      return { ok: false };
    }
    return { ok: true, decoded: once };
  } catch {
    return { ok: false };
  }
}

function hasTraversalSegment(pathValue: string): boolean {
  return pathValue.split('/').some((seg) => seg === '..');
}

function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function cacheControlFor(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized === '' || normalized === 'index.html') return 'no-cache';
  if (normalized.startsWith('assets/') || HASHED_ASSET_PATTERN.test(normalized)) {
    return 'public, max-age=31536000, immutable';
  }
  return 'public, max-age=3600';
}

function sendFile(
  reply: FastifyReply,
  realRoot: string,
  filePath: string,
  relPath: string,
): FastifyReply {
  let realTarget: string;
  try {
    realTarget = realpathSync(filePath);
  } catch {
    return reply.code(404).send({ error: 'not_found' });
  }
  if (!isWithinDir(realRoot, realTarget)) {
    return reply.code(403).send({ error: 'forbidden' });
  }
  const body = readFileSync(realTarget);
  return reply
    .code(200)
    .header('content-type', contentTypeFor(realTarget))
    .header('cache-control', cacheControlFor(relPath))
    .header('x-content-type-options', 'nosniff')
    .send(body);
}

function serveStaticRequest(
  req: FastifyRequest,
  reply: FastifyReply,
  realRoot: string,
): FastifyReply {
  const rawPath = (req.url.split('?')[0] ?? '/').trim() || '/';
  if (isApiPath(rawPath)) {
    return reply.code(404).send({ error: 'not_found' });
  }

  const decoded = decodeRequestPath(rawPath);
  if (!decoded.ok) {
    return reply.code(403).send({ error: 'forbidden' });
  }
  const normalizedPath = `/${decoded.decoded.replace(/^\/+/, '')}`;
  if (isApiPath(normalizedPath)) {
    return reply.code(404).send({ error: 'not_found' });
  }

  const relPath = decoded.decoded.replace(/^\/+/, '');
  const candidate = resolve(realRoot, relPath);
  if (!isWithinDir(realRoot, candidate)) {
    return reply.code(403).send({ error: 'forbidden' });
  }

  if (relPath !== '' && existsSync(candidate)) {
    const stat = statSync(candidate);
    if (stat.isFile()) {
      return sendFile(reply, realRoot, candidate, relPath);
    }
    if (stat.isDirectory()) {
      const nestedIndex = join(candidate, 'index.html');
      if (existsSync(nestedIndex) && statSync(nestedIndex).isFile()) {
        return sendFile(reply, realRoot, nestedIndex, `${relPath}/index.html`);
      }
    }
  }

  // Missing files inside /assets/ or with static asset extensions must return 404
  // instead of silently returning text/html for broken JS/CSS/image URLs.
  const ext = extname(relPath).toLowerCase();
  if (relPath.startsWith('assets/') || ASSET_EXTENSIONS.has(ext)) {
    return reply.code(404).send({ error: 'not_found' });
  }

  const indexPath = join(realRoot, 'index.html');
  if (!existsSync(indexPath) || !statSync(indexPath).isFile()) {
    return reply.code(404).send({ error: 'not_found' });
  }
  return sendFile(reply, realRoot, indexPath, 'index.html');
}

/**
 * Register static asset serving and SPA `index.html` fallback on a Fastify
 * instance without shadowing `/v1/*` or `/healthz` routes. Prevents path
 * traversal (including encoded segments and symlink escapes) and applies strict
 * `Content-Type` and `Cache-Control` headers.
 */
export function registerStaticUi(app: FastifyInstance, uiDir: string): void {
  const resolved = resolve(uiDir);
  const realRoot = existsSync(resolved) ? realpathSync(resolved) : resolved;
  const handler = async (req: FastifyRequest, reply: FastifyReply) =>
    serveStaticRequest(req, reply, realRoot);

  app.get('/', handler);
  app.get('/*', handler);
}
