// node --test scripts/test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEV = fileURLToPath(new URL('../dev.mjs', import.meta.url));

/** A fake service that prints its env, records its pid, and runs until it is stopped. */
function fakeService(root, name, { ignoreSigterm = false } = {}) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const script = `
    ${ignoreSigterm ? "process.on('SIGTERM', () => {});" : ''}
    require('fs').writeFileSync(${JSON.stringify(join(dir, 'pid'))}, String(process.pid));
    console.log('hello from ${name}, origin ' + process.env.FRONTEND_URL);
    setInterval(() => {}, 1000);`;
  writeFileSync(join(dir, 'server.cjs'), script);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { start: 'node server.cjs' } }));
  return dir;
}

/** Kill whatever fake services are still running under root (cleanup when a test fails midway). */
function killServices(root) {
  for (const name of ['payment-service', 'backend', 'frontend']) {
    try {
      process.kill(Number(readFileSync(join(root, name, 'pid'), 'utf8')), 'SIGKILL');
    } catch {
      // never started or already gone
    }
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

test('npm run dev starts each service with prefixed logs, skips one without a start script, and Ctrl-C stops them all', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dev-launcher-'));
  t.after(() => {
    killServices(root);
    rmSync(root, { recursive: true, force: true });
  });
  const payment = fakeService(root, 'payment-service');
  const frontend = fakeService(root, 'frontend');
  mkdirSync(join(root, 'backend')); // only a .gitkeep, as before M2 lands

  const env = { ...process.env, DEV_SERVICES_DIR: root };
  delete env.FRONTEND_URL;
  const dev = spawn(process.execPath, [DEV], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => dev.kill('SIGKILL'));
  let out = '';
  dev.stdout.on('data', (d) => (out += d));
  dev.stderr.on('data', (d) => (out += d));

  await until(() => out.includes('hello from payment-service') && out.includes('hello from frontend'), `both services in:\n${out}`);
  assert.match(out, /^\[payment-service\] hello from payment-service, origin http:\/\/localhost:3000$/m);
  assert.match(out, /^\[frontend\s*\] hello from frontend, origin http:\/\/localhost:3000$/m);
  assert.match(out, /^\[backend\s*\] skipped: .*no "start" script/m);

  const pids = [payment, frontend].map((dir) => Number(readFileSync(join(dir, 'pid'), 'utf8')));
  assert.ok(pids.every(alive));

  const exited = new Promise((resolve) => dev.on('exit', (code) => resolve(code)));
  dev.kill('SIGINT');
  assert.equal(await exited, 0);
  await until(() => !pids.some(alive), 'every service process to stop');
});

test('a service that ignores SIGTERM is still killed when the launcher stops', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dev-launcher-'));
  t.after(() => {
    killServices(root);
    rmSync(root, { recursive: true, force: true });
  });
  const stubborn = fakeService(root, 'payment-service', { ignoreSigterm: true });

  const dev = spawn(process.execPath, [DEV], { env: { ...process.env, DEV_SERVICES_DIR: root }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => dev.kill('SIGKILL'));
  let out = '';
  dev.stdout.on('data', (d) => (out += d));
  await until(() => out.includes('hello from payment-service'), 'the service to start');
  const pid = Number(readFileSync(join(stubborn, 'pid'), 'utf8'));

  dev.kill('SIGINT');
  await until(() => !alive(pid), 'the stubborn service to be killed', 10_000);
});
