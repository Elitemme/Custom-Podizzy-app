import { existsSync, readFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const appRoot = fileURLToPath(new URL('../', import.meta.url));
export const hostOrigin = 'http://localhost:3000';
export function readLocalEnvironment() {
  process.chdir(appRoot);
  if (Number(process.versions.node.split('.')[0]) !== 24) throw new Error('Install Node.js 24 LTS from https://nodejs.org/en/download first.');
  if (!existsSync('.env')) {
    const setup = spawnSync(process.execPath, ['scripts/setup.mjs'], { stdio: 'inherit' });
    if (setup.status !== 0) throw new Error('Local setup failed.');
  }
  const env = { ...parseEnv(readFileSync('.env', 'utf8')), ...process.env };
  if (!env.HOST_ACCESS_KEY || env.HOST_ACCESS_KEY.length < 32) throw new Error('Your .env needs a HOST_ACCESS_KEY of at least 32 characters.');
  return env;
}
export function checkPortAvailable() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', () => reject(new Error('Port 3000 is already in use. Stop the old studio with Ctrl+C, then reopen this launcher.')));
    probe.listen(3000, '127.0.0.1', () => probe.close(resolve));
  });
}
export function validateGuestOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('The public guest address must be an HTTPS origin, without paths or passwords.');
  return url.origin;
}
export function tunnelOriginFromOutput(text) {
  return text.match(/https:\/\/[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com\b/i)?.[0] || null;
}
export function startServer(env, guestOrigin) {
  return spawn(process.execPath, ['server/index.mjs'], { cwd: appRoot, stdio: 'inherit', env: {
    ...env, NODE_ENV: 'development', PORT: '3000', LISTEN_HOST: '127.0.0.1', PUBLIC_ORIGIN: hostOrigin,
    STUDIO_HOST_ORIGIN: guestOrigin ? hostOrigin : '', STUDIO_GUEST_ORIGIN: guestOrigin || ''
  }});
}
export async function waitForServer(child) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('The studio server exited before it was ready.');
    try { const response = await fetch(hostOrigin + '/api/health', { signal: AbortSignal.timeout(500) }); if (response.ok && (await response.json()).app === 'custom-podcast-studio') return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('The studio did not start. Check the terminal messages above.');
}
export function printHostInstructions(env) {
  console.log('\nHOST: open ' + hostOrigin + ' on this computer.');
  console.log('Your private HOST ACCESS CODE:\n' + env.HOST_ACCESS_KEY);
  console.log('\nRemote-session recordings (one file per person) are saved in:\n' + resolve(appRoot, env.RECORDINGS_DIR || 'recordings'));
  console.log('\nUse Chrome or Edge.');
  console.log('Keep this window and the browser open. Press Ctrl+C to stop.');
}
