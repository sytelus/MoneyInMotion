/**
 * Dependency-free smoke test for the production-pruned VM installation.
 *
 * Starts the compiled server twice against an isolated temporary data root and
 * verifies liveness, SPA deep links, Helmet headers, and data persistence. It
 * intentionally uses only Node built-ins so it still runs after `npm prune`.
 */

import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverEntry = path.join(repositoryRoot, 'packages/server/dist/index.js');
const webEntry = path.join(repositoryRoot, 'packages/web/dist/index.html');

if (!fs.existsSync(serverEntry) || !fs.existsSync(webEntry)) {
  throw new Error('Production build is missing. Run npm run build (or run.bat / ./run.sh) first.');
}

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mim-production-smoke-'));
const temporaryHome = path.join(temporaryRoot, 'home');
const username = 'smoke-user';
let activeChild = null;

fs.mkdirSync(path.join(temporaryHome, '.moneyinmotion'), { recursive: true });

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : null;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  if (port == null) throw new Error('Could not reserve a smoke-test port.');
  return port;
}

async function stopServer(child) {
  if (child.exitCode != null || child.signalCode != null) return;
  child.kill('SIGTERM');
  const closed = new Promise((resolve) => child.once('close', resolve));
  const timedOut = await Promise.race([closed.then(() => false), delay(5_000).then(() => true)]);
  if (timedOut && child.exitCode == null) {
    child.kill('SIGKILL');
    await closed;
  }
}

async function startServer(port) {
  fs.writeFileSync(
    path.join(temporaryHome, '.moneyinmotion', 'config.json'),
    JSON.stringify({ dataRoot: temporaryRoot, username, port }, null, 2),
    'utf-8',
  );
  const output = [];
  const child = spawn(process.execPath, [serverEntry], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      // os.homedir() reads HOME on POSIX but USERPROFILE on Windows. Set both
      // so the smoke server can never pick up the real user's config.
      HOME: temporaryHome,
      USERPROFILE: temporaryHome,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  activeChild = child;
  child.stdout.on('data', (chunk) => output.push(String(chunk)));
  child.stderr.on('data', (chunk) => output.push(String(chunk)));

  const healthUrl = `http://127.0.0.1:${port}/api/health`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) {
      throw new Error(`Production server exited early (${child.exitCode}).\n${output.join('')}`);
    }
    const healthy = await fetch(healthUrl, { signal: AbortSignal.timeout(1_000) }).then(
      (response) => response.ok,
      // The listener may still be starting; retry until the bounded deadline.
      () => false,
    );
    if (healthy) {
      // run.bat and run.sh rely on the server to print the URL to open.
      // The default host is 127.0.0.1, so that is the address it prints.
      const url = `http://127.0.0.1:${port}`;
      const printDeadline = Date.now() + 2_000;
      while (!output.join('').includes(url) && Date.now() < printDeadline) await delay(50);
      if (output.join('').includes(url)) return { child, output };
      await stopServer(child);
      throw new Error(`The server did not print the URL to open (${url}).\n${output.join('')}`);
    }
    await delay(100);
  }
  await stopServer(child);
  throw new Error(`Production server did not become healthy.\n${output.join('')}`);
}

async function verifyServer(port) {
  const health = await fetch(`http://127.0.0.1:${port}/api/health`);
  const healthBody = await health.json();
  if (!health.ok || healthBody.status !== 'ok' || healthBody.environment !== 'production') {
    throw new Error(`Unexpected health response: ${JSON.stringify(healthBody)}`);
  }
  if (health.headers.get('cache-control') !== 'no-store') {
    throw new Error('API responses must not be cached.');
  }

  // Probe newer read-only contracts as well as liveness: a stale API paired
  // with a recent website must not pass release verification.
  for (const route of ['/api/accounts/disconnected', '/api/import/files']) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`);
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      throw new Error(`Production API contract unavailable: ${route}`);
    }
    await response.json();
  }

  const foreignMutation = await fetch(`http://127.0.0.1:${port}/api/import/folder`, {
    method: 'POST',
    headers: { Origin: 'https://unrelated.invalid' },
  });
  if (foreignMutation.status !== 403) {
    throw new Error('Foreign browser mutations must be blocked before upload processing.');
  }

  for (const route of [
    '/',
    '/transactions?basis=records',
    '/imports?tab=sources',
    '/review',
    '/welcome',
    '/accounts',
    '/rules',
    '/settings',
  ]) {
    const deepLink = await fetch(`http://127.0.0.1:${port}${route}`);
    const html = await deepLink.text();
    if (!deepLink.ok || !html.includes('<div id="root"></div>')) {
      throw new Error(`The production server did not serve the React SPA fallback for ${route}.`);
    }
    if (!deepLink.headers.has('content-security-policy')) {
      throw new Error('The production response is missing Helmet security headers.');
    }
  }

  const unknownApi = await fetch(`http://127.0.0.1:${port}/api/not-a-route`);
  const unknownApiBody = await unknownApi.json();
  if (unknownApi.status !== 404 || unknownApiBody.status !== 404) {
    throw new Error(`Unknown API route did not return JSON 404: ${JSON.stringify(unknownApiBody)}`);
  }
}

try {
  const port = await availablePort();
  let running = await startServer(port);
  await verifyServer(port);

  const sentinelPath = path.join(temporaryRoot, username, 'Statements', 'smoke-sentinel.txt');
  fs.writeFileSync(sentinelPath, 'preserve me', 'utf-8');
  await stopServer(running.child);
  activeChild = null;

  running = await startServer(port);
  await verifyServer(port);
  if (fs.readFileSync(sentinelPath, 'utf-8') !== 'preserve me') {
    throw new Error('The configured data root did not survive a server restart.');
  }
  await stopServer(running.child);
  activeChild = null;
  console.log('Production smoke test passed.');
} finally {
  if (activeChild) await stopServer(activeChild);
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}
