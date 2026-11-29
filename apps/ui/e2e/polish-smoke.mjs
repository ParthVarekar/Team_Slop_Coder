// Weft UI + static daemon serving smoke E2E.
// Run: pnpm build && pnpm test:e2e:polish
// Optional: WEFT_CHROME_PATH=<chrome.exe> to reuse an installed Chromium.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const daemonCli = join(root, 'apps', 'daemon', 'dist', 'cli.js');
const uiDistIndex = join(root, 'apps', 'ui', 'dist', 'index.html');
const fwd = (p) => p.replace(/\\/g, '/');

const temp = mkdtempSync(join(tmpdir(), 'weft-polish-e2e-'));
const dataDir = join(temp, '.weft');
const repoDir = join(temp, 'repo');
const configPath = join(temp, 'weft.config.json');

let baseUrl = '';
let daemon;
let browser;
let secret = '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, label, timeoutMs = 30_000) {
  const start = Date.now();
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* retry */
    }
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await sleep(250);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = netServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function git(args) {
  execFileSync('git', args, { cwd: repoDir, stdio: 'ignore' });
}

function postHook(body) {
  return fetch(`${baseUrl}/v1/hooks/claude`, {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function teardown() {
  await browser?.close().catch(() => {});
  if (secret && baseUrl) {
    await fetch(`${baseUrl}/v1/shutdown`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}` },
    }).catch(() => {});
  }
  daemon?.kill();
  await sleep(500);
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* best-effort */
  }
}

async function main() {
  assert.ok(existsSync(daemonCli), 'daemon dist missing — run pnpm build first');
  assert.ok(existsSync(uiDistIndex), 'UI dist missing — run pnpm build first');

  // Git fixture with branches for conflict detection and a dirty file for diffing.
  execFileSync('git', ['init', '-q', repoDir], { stdio: 'ignore' });
  git(['checkout', '-B', 'main']);
  git(['config', 'user.email', 'e2e@weft.local']);
  git(['config', 'user.name', 'Weft E2E']);
  git(['config', 'commit.gpgsign', 'false']);
  git(['config', 'core.autocrlf', 'false']);

  const appFile = join(repoDir, 'src', 'app.ts');
  mkdirSync(join(repoDir, 'src'), { recursive: true });
  writeFileSync(
    appFile,
    'export function greet(name: string): string {\n  return "hello " + name;\n}\n',
  );
  git(['add', 'src/app.ts']);
  git(['commit', '-qm', 'base']);

  git(['checkout', '-qb', 'feat/alpha']);
  writeFileSync(
    appFile,
    'export function greet(name: string): string {\n  return "hi " + name;\n}\n',
  );
  git(['commit', '-qam', 'alpha greeting']);

  git(['checkout', '-q', 'main']);
  git(['checkout', '-qb', 'feat/beta']);
  writeFileSync(
    appFile,
    'export function greet(name: string): string {\n  return "hey " + name;\n}\n',
  );
  git(['commit', '-qam', 'beta greeting']);

  git(['checkout', '-q', 'main']);
  writeFileSync(
    appFile,
    'export function greet(name: string): string {\n  return "welcome " + name;\n}\n',
  );

  // Daemon configuration with a local validation check.
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        mode: 'solo',
        validation: {
          timeoutMs: 30_000,
          checks: [
            {
              check_id: 'smoke-check',
              command: process.execPath,
              args: ['-e', "console.log('smoke-ok')"],
              selection: 'full',
            },
          ],
        },
      },
      null,
      2,
    ),
  );

  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  daemon = spawn(
    process.execPath,
    [
      daemonCli,
      'start',
      '--config',
      fwd(configPath),
      '--data-dir',
      fwd(dataDir),
      '--port',
      String(port),
      '--log-level',
      'warn',
    ],
    { cwd: root, stdio: 'ignore' },
  );

  await waitFor(async () => (await fetch(`${baseUrl}/healthz`)).ok, 'daemon healthz');
  secret = JSON.parse(readFileSync(join(dataDir, 'identity.json'), 'utf8')).hook_secret;

  const uiRes = await fetch(baseUrl);
  assert.equal(uiRes.status, 200, 'daemon must serve static UI at /');
  assert.ok(
    (uiRes.headers.get('content-type') ?? '').includes('text/html'),
    'static UI / must return text/html',
  );
  console.log(`✓ daemon serving built static UI directly at ${baseUrl}`);

  const launch = { headless: true, args: ['--no-sandbox'] };
  if (process.env.WEFT_CHROME_PATH) launch.executablePath = process.env.WEFT_CHROME_PATH;
  browser = await chromium.launch(launch);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Sessions', exact: true }).waitFor();

  // 1. Register repo + verify Stream view with live hook activity.
  await page.getByRole('button', { name: 'Repositories', exact: true }).click();
  await page.getByRole('button', { name: 'Register repository' }).click();
  await page.getByPlaceholder('Absolute path to git repo').fill(fwd(repoDir));
  await page.getByRole('button', { name: 'Register', exact: true }).click();
  await page.getByTitle('Scan now').waitFor();

  const sid = 'polish-smoke-session';
  for (const h of [
    {
      hook_event_name: 'SessionStart',
      session_id: sid,
      cwd: fwd(repoDir),
      model: 'claude-sonnet-4',
      source: 'startup',
    },
    { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'Verify workspace polish' },
    {
      hook_event_name: 'PreToolUse',
      session_id: sid,
      tool_name: 'Edit',
      tool_use_id: 'e1',
      tool_input: { file_path: 'src/app.ts' },
    },
    {
      hook_event_name: 'PostToolUse',
      session_id: sid,
      tool_name: 'Edit',
      tool_use_id: 'e1',
      tool_input: { file_path: 'src/app.ts' },
      tool_response: { success: true },
    },
    { hook_event_name: 'Stop', session_id: sid },
  ]) {
    assert.equal((await postHook(h)).status, 202);
  }
  await page.getByRole('button', { name: 'Refresh lists' }).click();
  await page.getByRole('heading', { name: 'Activity', exact: true }).waitFor();
  await page.locator('[data-item-index]').first().waitFor();
  console.log('✓ Stream view rendered live hook events');

  // 2. Keyboard shortcuts dialog via '?'.
  await page.getByRole('button', { name: 'Stream', exact: true }).click();
  await page.keyboard.press('?');
  const shortcutDialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await shortcutDialog.waitFor();
  await shortcutDialog.getByText('Toggle keyboard shortcuts help').waitFor();
  await shortcutDialog.getByRole('button', { name: 'Close keyboard shortcuts' }).click();
  await shortcutDialog.waitFor({ state: 'hidden' });
  console.log('✓ ? Keyboard shortcuts dialog');

  // 3. Admin Adapters modal.
  await page.getByRole('button', { name: 'Adapters & Webhooks' }).click();
  const adminDialog = page.getByRole('dialog', { name: 'Settings and Administration' });
  await adminDialog.waitFor();
  await adminDialog.getByText('claude-code', { exact: true }).waitFor();
  await adminDialog.getByText('antigravity', { exact: true }).waitFor();
  await adminDialog.getByText('Hard-block enforced', { exact: true }).first().waitFor();
  assert.equal(await adminDialog.getByText('Hard-block enforced', { exact: true }).count(), 2);
  await adminDialog
    .getByRole('button', { name: /emitted event types/ })
    .first()
    .click();
  await adminDialog.getByRole('button', { name: 'Close administration settings' }).click();
  await adminDialog.waitFor({ state: 'hidden' });
  console.log('✓ Admin Adapters modal');

  // 4. Task Inspector: create task, post comment, load handoff bundle.
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await page.getByRole('button', { name: 'New task' }).click();
  await page.getByPlaceholder('Task title').fill('Polish smoke task');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: /Polish smoke task/ }).click();

  const inspector = page.locator('aside').last();
  await inspector.getByRole('heading', { name: 'Task', exact: true }).waitFor();
  await inspector.getByPlaceholder('Write a task comment…').fill('Smoke comment from inspector');
  await inspector.getByRole('button', { name: 'Comment', exact: true }).click();
  await inspector.getByText('Smoke comment from inspector').waitFor();
  await inspector.getByText('Comments (1)').waitFor();

  await inspector.getByRole('button', { name: 'Load handoff', exact: true }).click();
  await inspector.getByText(/digest:/).waitFor();
  console.log('✓ Task Inspector comments and handoff bundle');

  // 5. Changes view + Unified / Split diff toggle.
  await page.getByRole('button', { name: 'Changes', exact: true }).click();
  await page.getByRole('heading', { name: 'Changes', exact: true }).waitFor();
  await page.getByText('src/app.ts', { exact: true }).waitFor();
  const unifiedBtn = page.getByRole('button', { name: 'Unified', exact: true });
  await unifiedBtn.waitFor();
  assert.equal(await unifiedBtn.getAttribute('aria-pressed'), 'true');
  await page
    .getByText(/welcome/)
    .first()
    .waitFor();

  const splitBtn = page.getByRole('button', { name: 'Split', exact: true });
  await splitBtn.click();
  assert.equal(await splitBtn.getAttribute('aria-pressed'), 'true');
  await page.locator('table.table-fixed').waitFor();
  console.log('✓ Changes view with Unified and Split diff');

  // 6. Conflicts view + detect.
  await page.getByRole('button', { name: 'Conflicts', exact: true }).click();
  await page.getByRole('heading', { name: 'Local Conflict & Overlap Detection' }).waitFor();
  await page.getByPlaceholder('task_id').fill('task_alpha');
  await page.getByPlaceholder('branch ref').fill('feat/alpha');
  await page.getByRole('button', { name: 'Add branch', exact: true }).click();
  await page.getByPlaceholder('task_id').fill('task_beta');
  await page.getByPlaceholder('branch ref').fill('feat/beta');
  await page.getByRole('button', { name: 'Add branch', exact: true }).click();
  await page.getByRole('button', { name: 'Detect conflicts', exact: true }).click();
  await page.getByText(/Merge-tree textual gate/).waitFor();
  await page.getByText('File overlap', { exact: true }).waitFor();
  console.log('✓ Conflicts view and detection sweep');

  // 7. Validation view + configured check list + run.
  await page.getByRole('button', { name: 'Validation', exact: true }).click();
  await page.getByRole('heading', { name: 'Validation', exact: true }).waitFor();
  await page.getByRole('cell', { name: 'smoke-check', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Run validation', exact: true }).click();
  await page.getByText('1/1 passed').first().waitFor({ timeout: 30_000 });
  console.log('✓ Validation view check matrix and run');

  // 8. Merge & Health view.
  await page.getByRole('button', { name: 'Merge & Health', exact: true }).click();
  await page.getByRole('heading', { name: 'Merge Queue & Repo Health' }).waitFor();
  await page.getByRole('heading', { name: 'Merge Queue', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Health & Failure Attribution' }).waitFor();
  await page.getByText(/Local merge queue executor requires daemon team mode/).waitFor();
  console.log('✓ Merge & Health view');

  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
  console.log('\nPolish smoke E2E PASSED');
}

main()
  .then(teardown)
  .catch(async (err) => {
    console.error('\nE2E FAILED:', err);
    await teardown();
    process.exit(1);
  });
