import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createStudioServer } from '../server/app.mjs';
import { openDatabase } from '../server/database.mjs';
import { iceConfiguration } from '../lib/room-service.ts';
import { validateGuestOrigin, tunnelOriginFromOutput } from '../scripts/local-runtime.mjs';

test('local host and HTTPS guests share a room without exposing host privileges', async t => {
  const db = openDatabase(':memory:');
  const key = 'test-only-guest-access-host-password-at-least-32-characters';
  const hostOrigin = 'http://localhost:3000', guestOrigin = 'https://guest-test.trycloudflare.com';
  const server = createStudioServer({ accessKey: key, production: false, database: db, origin: hostOrigin, hostOrigin, guestOrigin });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  function request(origin, path, body, cookie = '', extra = {}) {
    const bytes = body === undefined ? null : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method: bytes ? 'POST' : 'GET', headers: {
        Host: new URL(origin).host, Origin: origin, ...(cookie ? { Cookie: cookie } : {}),
        ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bytes) } : {}), ...extra
      } }, res => { let content = ''; res.on('data', c => content += c); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(content) })); });
      req.on('error', reject); req.end(bytes);
    });
  }
  const login = await request(hostOrigin, '/api/auth/login', { accessKey: key }); assert.equal(login.status, 200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const host = await request(hostOrigin, '/api/auth/me', undefined, cookie);
  assert.equal(host.data.authenticated, true); assert.equal(host.data.guestOrigin, guestOrigin);
  const outsider = await request(guestOrigin, '/api/auth/me', undefined, cookie);
  assert.equal(outsider.data.authenticated, false); assert.equal(outsider.data.hostOnlyLocal, true);
  assert.ok(!JSON.stringify(outsider.data).includes(key));
  assert.equal((await request(guestOrigin, '/api/auth/login', { accessKey: key })).status, 403);
  assert.equal((await request(guestOrigin, '/api/studio', { action: 'create' }, cookie)).status, 401);
  const room = (await request(hostOrigin, '/api/studio', { action: 'create', title: 'Remote episode', mode: 'audio', name: 'Host' }, cookie)).data;
  const guest = await request(guestOrigin, '/api/studio', { action: 'join', roomId: room.roomId, invite: room.invite, name: 'Guest', consent: true });
  assert.equal(guest.status, 201);
  const configQuery = new URLSearchParams({ action: 'config', roomId: room.roomId, peerId: guest.data.peerId });
  const config = await request(guestOrigin, '/api/studio?' + configQuery, undefined, '', { 'X-Peer-Token': guest.data.token });
  assert.equal(config.status, 200); assert.equal(config.data.relay, 'direct');
  assert.equal((await request(guestOrigin, '/api/studio', { action: 'state', roomId: room.roomId, peerId: guest.data.peerId, recording: true }, '', { 'X-Peer-Token': guest.data.token })).status, 403);
  assert.equal((await request(hostOrigin, '/api/studio', { action: 'state', roomId: room.roomId, peerId: room.peerId, recording: true }, cookie, { 'X-Peer-Token': room.token })).status, 200);
  assert.equal((await request(guestOrigin, '/api/studio', { action: 'inspect', roomId: room.roomId, invite: room.invite }, '', { Origin: 'https://evil.test' })).status, 403);
  assert.equal((await request(hostOrigin, '/api/auth/login', { accessKey: key }, '', { Origin: guestOrigin })).status, 403);
  assert.equal((await request(hostOrigin, '/api/auth/me', undefined, cookie, { 'CF-Connecting-IP': '203.0.113.15' })).status, 421);
  assert.equal((await request('https://unexpected.test', '/api/auth/me')).status, 421);
});

test('guest links require HTTPS and tunnel logs cannot supply arbitrary origins', () => {
  assert.equal(validateGuestOrigin('https://my-studio.example/'), 'https://my-studio.example');
  for (const url of ['http://studio.test', 'https://user:pass@studio.test', 'https://studio.test/path', 'https://studio.test/?token=secret']) assert.throws(() => validateGuestOrigin(url));
  assert.equal(tunnelOriginFromOutput('Tunnel ready: https://four-words-test-link.trycloudflare.com'), 'https://four-words-test-link.trycloudflare.com');
  assert.equal(tunnelOriginFromOutput('https://evil.test'), null);
});

test('TURN status reflects configured relay servers instead of assuming a public relay works', async () => {
  assert.equal((await iceConfiguration({})).relay, 'direct');
  assert.equal((await iceConfiguration({ RTC_ICE_SERVERS_JSON: JSON.stringify([{ urls: 'turns:relay.test:443', username: 'user', credential: 'test-only' }]) })).relay, 'configured');
  assert.equal((await iceConfiguration({ RTC_ICE_SERVERS_JSON: JSON.stringify([{ urls: 'stun:stun.cloudflare.com:3478' }]) })).relay, 'direct');
});
