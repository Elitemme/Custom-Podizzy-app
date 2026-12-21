import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

test('packaged guest launcher configures a tunnel address and keeps the host at localhost', { skip: process.platform === 'win32', timeout: 20000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'studio-launcher-'));
  const source = fileURLToPath(new URL('../', import.meta.url));
  let launcher, output = '';
  try {
    for (const folder of ['scripts', 'server', 'dist']) await cp(join(source, folder), join(temp, folder), { recursive: true });
    await cp(join(source, 'package.json'), join(temp, 'package.json'));
    await writeFile(join(temp, '.env'), 'HOST_ACCESS_KEY=test-only-launcher-secret-at-least-32-characters\nDATABASE_PATH=./data/test.sqlite\nPUBLIC_ORIGIN=https://old-address.invalid\nNODE_ENV=production\n');
    await mkdir(join(temp, 'tools'));
    await writeFile(join(temp, 'tools', 'cloudflared'), `#!/usr/bin/env node\nif (process.argv.includes('--version')) { console.log('test cloudflared'); } else { process.stderr.write('https://test-guest-'); setTimeout(() => process.stderr.write('public-link.trycloudflare.com\\n'), 20); setInterval(() => {}, 1000); }\n`, { mode: 0o755 });
    const env = { ...process.env }; for (const key of ['PUBLIC_ORIGIN', 'HOST_ACCESS_KEY', 'STUDIO_PUBLIC_URL', 'STUDIO_GUEST_ORIGIN', 'STUDIO_HOST_ORIGIN', 'DATABASE_PATH']) delete env[key];
    launcher = spawn(process.execPath, ['scripts/start-guests.mjs'], { cwd: temp, env, stdio: ['ignore', 'pipe', 'pipe'] });
    launcher.stdout.on('data', c => { output += c; }); launcher.stderr.on('data', c => { output += c; });
    for (let i = 0; i < 90 && !output.includes('Guest entry address:'); i++) { if (launcher.exitCode !== null) break; await new Promise(r => setTimeout(r, 100)); }
    assert.ok(output.includes('Guest entry address: https://test-guest-public-link.trycloudflare.com'), 'launcher must report a configured public guest address');
    assert.ok(output.includes('HOST: open http://localhost:3000'));
    const response = await fetch('http://localhost:3000/api/auth/me');
    const config = await response.json(); assert.equal(config.guestOrigin, 'https://test-guest-public-link.trycloudflare.com'); assert.equal(config.hostOnlyLocal, false);
  } finally {
    if (launcher && launcher.exitCode === null) { const exit = once(launcher, 'exit'); launcher.kill('SIGTERM'); await exit; }
    await rm(temp, { recursive: true, force: true });
  }
});
