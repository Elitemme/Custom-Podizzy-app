import { existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { appRoot, readLocalEnvironment, checkPortAvailable, validateGuestOrigin, tunnelOriginFromOutput, startServer, waitForServer, printHostInstructions } from './local-runtime.mjs';

let tunnel, server, stopping = false;
function stop() { stopping = true; server?.kill(); tunnel?.kill(); }
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
try {
  const env = readLocalEnvironment();
  await checkPortAvailable();
  let guestOrigin;
  if (env.STUDIO_PUBLIC_URL) {
    guestOrigin = validateGuestOrigin(env.STUDIO_PUBLIC_URL);
    console.log('Using your existing public route. Keep its tunnel running separately.');
  } else {
    const binaryName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    const local = join(appRoot, 'tools', binaryName);
    const binary = existsSync(local) ? local : binaryName;
    const version = spawnSync(binary, ['--version'], { stdio: 'ignore', timeout: 10000 });
    if (version.error || version.status !== 0) throw new Error('Install cloudflared first: https://developers.cloudflare.com/tunnel/downloads/\nWindows: install the 64-bit MSI, then close and reopen the launcher.\nMac with Homebrew: brew install cloudflared\nOr place the official executable in this app\'s tools folder.');
    console.log('Creating a temporary HTTPS guest address. This may take about a minute...');
    tunnel = spawn(binary, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:3000'], { stdio: ['ignore', 'pipe', 'pipe'], env });
    guestOrigin = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => { reject(new Error('The guest tunnel did not connect within 90 seconds. Check your internet connection and try again.')); }, 90000);
      timer.unref();
      const receive = chunk => {
        output = (output + chunk.toString()).slice(-16000);
        const address = tunnelOriginFromOutput(output);
        if (address) { clearTimeout(timer); resolve(validateGuestOrigin(address)); }
      };
      tunnel.stdout.on('data', receive); tunnel.stderr.on('data', receive);
      tunnel.once('error', error => { clearTimeout(timer); reject(error); });
      tunnel.once('exit', () => { clearTimeout(timer); reject(new Error('The tunnel stopped before connecting.\n' + output.slice(-1600))); });
    });
    tunnel.on('exit', () => {
      if (!stopping) console.error('\nGuest access disconnected. Finish and save your current take locally, then restart the guest launcher for a new invitation.');
    });
  }
  server = startServer(env, guestOrigin);
  server.once('error', error => { console.error(error.message); process.exitCode = 1; stop(); });
  server.once('exit', code => { if (code) process.exitCode = code; stop(); });
  await waitForServer(server);
  printHostInstructions(env);
  console.log('\nGuest entry address: ' + guestOrigin);
  console.log('In the host studio: Invite guests > Create remote session > Copy invitation.');
  console.log('Send the invitation, not your host access code. Up to three guests can join.');
  console.log('Test a short call before a full episode. Some networks require TURN relay credentials in .env.');
  if (!env.STUDIO_PUBLIC_URL) console.log('This temporary address changes on restart. The host keeps using localhost so browser recordings stay accessible.');
} catch (error) { console.error(error.message); process.exitCode = 1; stop(); }
