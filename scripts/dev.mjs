// `npm run dev`: start every service with `npm start`, prefix its output with its name, stop them all on Ctrl-C.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const SERVICES = ['payment-service', 'backend', 'frontend'];
// DEV_SERVICES_DIR exists for the launcher's own test; normally the repository's services/ folder.
const SERVICES_DIR = process.env.DEV_SERVICES_DIR ?? fileURLToPath(new URL('../services', import.meta.url));
const width = Math.max(...SERVICES.map((s) => s.length));

// Shared by the backend and the payment service for CORS (one origin for both).
const env = { ...process.env, FRONTEND_URL: process.env.FRONTEND_URL ?? 'http://localhost:3000' };

const say = (name, line) => process.stdout.write(`[${name.padEnd(width)}] ${line}\n`);

function hasStartScript(dir) {
  try {
    return Boolean(JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')).scripts?.start);
  } catch {
    return false;
  }
}

const children = new Map();
let stopping = false;

for (const name of SERVICES) {
  const dir = `${SERVICES_DIR}/${name}`;
  if (!hasStartScript(dir)) {
    say(name, `skipped: services/${name}/package.json has no "start" script yet`);
    continue;
  }
  // Its own process group, so a stop reaches npm and the node process it starts.
  const child = spawn('npm', ['start', '--silent'], { cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.set(name, child);
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => say(name, line));
  }
  child.on('exit', (code, signal) => {
    children.delete(name);
    if (!stopping) say(name, `exited (${signal ?? `code ${code}`})`);
    if (children.size === 0) process.exit(stopping ? 0 : 1);
  });
}

if (children.size === 0) {
  console.log('No service has a start script yet.');
  process.exit(1);
}

function stopAll() {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping all services…');
  for (const child of children.values()) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
  setTimeout(() => {
    for (const child of children.values()) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    process.exit(0);
  }, 5000).unref();
}

process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);
