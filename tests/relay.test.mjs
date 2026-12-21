import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioServer } from "../server/app.mjs";
import { openDatabase } from "../server/database.mjs";
import { createParser, encodeFrame } from "../server/relay.mjs";
const accessKey = "test-only-host-access-code-not-used-for-deployment-001";

async function studio(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "relay-")), db = openDatabase(":memory:");
  const server = createStudioServer({ accessKey, production: false, database: db, recordingsDir: root, ...options });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (data, headers = {}) => fetch(base + "/api/studio", { method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: JSON.stringify(data) });
  const cookie = (await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ accessKey }) })).headers.get("set-cookie").split(";")[0];
  const host = await (await post({ action: "create", mode: "audio", title: "Relay test", name: "James" }, { Cookie: cookie })).json();
  const joinRoom = async name => (await post({ action: "join", roomId: host.roomId, invite: host.invite, name, consent: true })).json();
  return { server, base, cookie, host, joinRoom };
}

function connect(base, who, { origin = base, cookie } = {}) {
  const ws = new WebSocket(base.replace("http", "ws") + "/api/relay", { headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) } });
  ws.binaryType = "arraybuffer";
  const messages = [], audio = [], waiters = [];
  const settle = () => { for (const w of [...waiters]) if (w.test()) { waiters.splice(waiters.indexOf(w), 1); w.resolve(); } };
  ws.onmessage = e => { if (typeof e.data === "string") messages.push(JSON.parse(e.data)); else audio.push(new Uint8Array(e.data)); settle(); };
  const closed = new Promise(resolve => { ws.onclose = e => { resolve(e.code); settle(); }; });
  ws.onerror = () => {};
  const until = (test, ms = 3000) => new Promise((resolve, reject) => { if (test()) return resolve(); const w = { test, resolve }; waiters.push(w); setTimeout(() => reject(new Error("timeout waiting")), ms); });
  const opened = new Promise((resolve, reject) => { ws.onopen = resolve; setTimeout(() => reject(new Error("no open")), 3000); });
  return { ws, messages, audio, closed, until, opened, auth: () => ws.send(JSON.stringify({ t: "auth", roomId: who.roomId, peerId: who.peerId, token: who.token })) };
}

test("live audio is relayed between host and guests through the studio server, tagged by sender", async t => {
  const { base, cookie, host, joinRoom } = await studio(t);
  const sam = await joinRoom("Sam"), ana = await joinRoom("Ana");
  const h = connect(base, host, { cookie }), s = connect(base, sam), a = connect(base, ana);
  await Promise.all([h.opened, s.opened, a.opened]); h.auth(); s.auth(); a.auth();
  await h.until(() => h.messages.some(m => m.t === "peers" && Object.keys(m.peers).length === 3));
  const peers = h.messages.filter(m => m.t === "peers").at(-1).peers;
  assert.deepEqual(new Set(Object.keys(peers)), new Set([host.peerId, sam.peerId, ana.peerId]));
  const samIndex = peers[sam.peerId];
  s.ws.send(new Uint8Array([1, 10, 20, 30]));
  await h.until(() => h.audio.length === 1); await a.until(() => a.audio.length === 1);
  assert.deepEqual([...h.audio[0]], [1, samIndex, 10, 20, 30], "host receives Sam's audio tagged with Sam's index");
  assert.deepEqual([...a.audio[0]], [1, samIndex, 10, 20, 30], "other guests receive it too");
  await new Promise(r => setTimeout(r, 100)); assert.equal(s.audio.length, 0, "a sender never gets its own audio back");
  h.ws.send(new Uint8Array([1, 99])); await s.until(() => s.audio.length === 1);
  assert.equal(s.audio[0][1], peers[host.peerId]);
  // Leaving updates everyone's peer list.
  a.ws.close(); await h.until(() => { const last = h.messages.filter(m => m.t === "peers").at(-1); return last && Object.keys(last.peers).length === 2; });
  h.ws.close(); s.ws.close();
});

test("relay refuses wrong tokens, other websites, hosts without the host cookie, and oversized or unauthenticated audio", async t => {
  const { base, cookie, host, joinRoom } = await studio(t);
  const sam = await joinRoom("Sam");
  const bad = connect(base, { ...sam, token: "f".repeat(64) }); await bad.opened; bad.auth(); assert.equal(await bad.closed, 4003);
  const evil = new WebSocket(base.replace("http", "ws") + "/api/relay", { headers: { Origin: "https://evil.example" } });
  assert.equal(await new Promise(resolve => { evil.onopen = () => resolve("opened"); evil.onerror = () => resolve("refused"); }), "refused", "cross-site WebSocket is refused at the handshake");
  const noCookie = connect(base, host); await noCookie.opened; noCookie.auth(); assert.equal(await noCookie.closed, 4003, "host peer needs the host cookie");
  const early = connect(base, sam); await early.opened; early.ws.send(new Uint8Array([1, 2, 3])); assert.equal(await early.closed, 1008, "audio before auth closes the socket");
  const s = connect(base, sam), h = connect(base, host, { cookie }); await Promise.all([s.opened, h.opened]); s.auth(); h.auth();
  await h.until(() => h.messages.some(m => m.t === "peers" && Object.keys(m.peers).length === 2));
  s.ws.send(new Uint8Array(5000).fill(1)); s.ws.send(new Uint8Array([1, 7]));
  await h.until(() => h.audio.length >= 1); await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(h.audio.map(f => f.length), [3], "oversized audio frame is ignored; the next normal frame still arrives");
  // A guest who has left the session can no longer join the relay.
  await fetch(base + "/api/studio", { method: "POST", headers: { "Content-Type": "application/json", Origin: base, "X-Peer-Token": sam.token }, body: JSON.stringify({ action: "leave", roomId: sam.roomId, peerId: sam.peerId }) });
  const gone = connect(base, sam); await gone.opened; gone.auth(); assert.equal(await gone.closed, 4003);
  s.ws.close(); h.ws.close();
});

test("in guest mode the relay is reachable through the tunnel for guests, and only from localhost for the host", async t => {
  const db = openDatabase(":memory:"), root = mkdtempSync(join(tmpdir(), "relay-"));
  const server = createStudioServer({ accessKey, production: false, database: db, recordingsDir: root, hostOrigin: "http://localhost:3000", guestOrigin: "https://guest.example" });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); rmSync(root, { recursive: true, force: true }); });
  const port = server.address().port;
  const attempt = headers => new Promise(resolve => { const ws = new WebSocket(`ws://127.0.0.1:${port}/api/relay`, { headers }); ws.onopen = () => { ws.close(); resolve("open"); }; ws.onerror = () => resolve("refused"); });
  // The client library sets Host from the URL, so we can only check the Origin/Host pairing it allows.
  assert.equal(await attempt({ Origin: "https://guest.example" }), "refused", "Host 127.0.0.1 is neither the guest nor the host address");
});

test("WebSocket frame parser handles masked, fragmented, and split frames and rejects unmasked ones", () => {
  const mask = (opcode, payload, fin = true) => { const key = Buffer.from([1, 2, 3, 4]), body = Buffer.from(payload.map((b, i) => b ^ key[i & 3])); return Buffer.concat([Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | payload.length]), key, body]); };
  const got = [], errors = [];
  const parse = createParser((op, p) => got.push([op, [...p]]), code => errors.push(code));
  const whole = mask(2, [1, 2, 3]); parse(whole.subarray(0, 3)); parse(whole.subarray(3));
  parse(Buffer.concat([mask(1, [104, 105], false), mask(0, [33])]));
  assert.deepEqual(got, [[2, [1, 2, 3]], [1, [104, 105, 33]]]);
  parse(Buffer.from([0x82, 0x01, 0x00])); assert.deepEqual(errors, [1002], "unmasked client frame is a protocol error");
  assert.deepEqual([...encodeFrame(2, Buffer.from([9]))], [0x82, 1, 9]); assert.equal(encodeFrame(2, Buffer.alloc(300)).readUInt16BE(2), 300);
});
