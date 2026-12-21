import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioServer } from "../server/app.mjs";
import { openDatabase } from "../server/database.mjs";
const accessKey = "test-only-host-access-code-not-used-for-deployment-001";

async function studio(t) {
  const root = mkdtempSync(join(tmpdir(), "studio-recordings-")), db = openDatabase(":memory:");
  const server = createStudioServer({ accessKey, production: false, database: db, recordingsDir: root });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data, headers = {}) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: JSON.stringify(data) });
  const login = await post("/api/auth/login", { accessKey }), cookie = login.headers.get("set-cookie").split(";")[0];
  const host = await (await post("/api/studio", { action: "create", mode: "audio", title: "Two continents", name: "James" }, { Cookie: cookie })).json();
  const guest = await (await post("/api/studio", { action: "join", roomId: host.roomId, invite: host.invite, name: "Sam (UK)", consent: true })).json();
  const studioCall = (who, data, extra = {}) => post("/api/studio", { roomId: who.roomId, peerId: who.peerId, ...data }, { "X-Peer-Token": who.token, ...extra });
  const upload = (who, take, kind, seq, body, extra = {}, headers = {}) => {
    const q = new URLSearchParams({ roomId: who.roomId, peerId: who.peerId, take, kind, seq: String(seq), ...extra });
    return fetch(`${base}/api/upload?${q}`, { method: "POST", headers: { Origin: base, "X-Peer-Token": who.token, ...headers }, body });
  };
  return { root, base, cookie, host, guest, studioCall, upload, db };
}

test("each person's own track is delivered in order to the host computer with a session manifest", async t => {
  const { root, cookie, host, guest, studioCall, upload } = await studio(t);
  const take = crypto.randomUUID();
  // Guests cannot upload before the host registers a take.
  assert.equal((await upload(guest, take, "track", 0, "x", { mime: "audio/webm;codecs=opus" })).status, 410);
  assert.equal((await studioCall(guest, { action: "state", recording: true, takeId: take })).status, 403);
  const started = await (await studioCall(host, { action: "state", recording: true, takeId: take }, { Cookie: cookie })).json();
  assert.equal(started.take, take); assert.match(started.folder, /Two-continents/);

  const start = Date.now();
  assert.equal((await upload(guest, take, "track", 0, "AAA", { mime: "audio/webm;codecs=opus", startedAt: String(start + 1200) })).status, 200);
  assert.equal((await upload(guest, take, "track", 0, "AAA")).status, 200, "retried chunk is accepted idempotently");
  const gap = await upload(guest, take, "track", 2, "CCC"); assert.equal(gap.status, 409); assert.equal((await gap.json()).expected, 1);
  assert.equal((await upload(guest, take, "track", 1, "BBB")).status, 200);
  assert.equal((await upload(guest, take, "track", 2, "CCC")).status, 200);
  assert.equal((await upload(guest, take, "track", 4, "", { final: "1" })).status, 409, "cannot finish with chunks missing");
  assert.equal((await upload(guest, take, "track", 3, "", { final: "1" })).status, 200);
  assert.equal((await upload(guest, take, "track", 3, "DDD")).status, 409, "finished tracks are closed");

  // Host: own isolated track plus the mix, from localhost with the host cookie.
  assert.equal((await upload(host, take, "track", 0, "HH", { mime: "audio/webm", startedAt: String(start) })).status, 403, "host uploads need the host cookie");
  assert.equal((await upload(host, take, "track", 0, "HH", { mime: "audio/webm", startedAt: String(start) }, { Cookie: cookie })).status, 200);
  assert.equal((await upload(host, take, "mix-audio", 0, "MM", { mime: "audio/webm", startedAt: String(start) }, { Cookie: cookie })).status, 200);
  assert.equal((await upload(guest, take, "mix-audio", 0, "XX", { mime: "audio/webm" })).status, 403, "guests cannot write the mix");
  assert.equal((await upload(guest, take, "track-video", 0, "XX", { mime: "audio/webm" })).status, 400, "kind and format must match");
  assert.equal((await upload(guest, take, "track", 0, "XX", {}, { "X-Peer-Token": "f".repeat(64) })).status, 403);

  const [folder] = readdirSync(root); const files = readdirSync(join(root, folder)).sort();
  const guestFile = files.find(f => f.startsWith("guest-Sam-UK-")); assert.ok(guestFile?.endsWith(".webm"), files.join());
  assert.equal(readFileSync(join(root, folder, guestFile), "utf8"), "AAABBBCCC");
  assert.ok(files.includes("backup-call-audio.webm")); assert.ok(files.some(f => f.startsWith("host-James-")));
  const manifest = JSON.parse(readFileSync(join(root, folder, "session.json"), "utf8"));
  const guestTrack = manifest.tracks.find(tr => tr.role === "guest");
  assert.equal(guestTrack.complete, true); assert.equal(guestTrack.bytes, 9); assert.equal(guestTrack.offsetSeconds, 1.2);
  assert.equal(manifest.tracks.find(tr => tr.kind === "mix-audio").offsetSeconds, 0);
});

test("host sees delivery progress and a guest can finish uploading after the session ends", async t => {
  const { root, base, cookie, host, guest, studioCall, upload } = await studio(t);
  const take = crypto.randomUUID();
  await studioCall(host, { action: "state", recording: true, takeId: take }, { Cookie: cookie });
  const q = who => new URLSearchParams({ roomId: who.roomId, peerId: who.peerId });
  const guestPoll = await (await fetch(`${base}/api/studio?${q(guest)}`, { headers: { "X-Peer-Token": guest.token } })).json();
  assert.equal(guestPoll.take, take); assert.equal(guestPoll.recording, true); assert.equal(typeof guestPoll.now, "number"); assert.equal(guestPoll.uploads, undefined, "guests do not see other people's upload state");
  await upload(guest, take, "track", 0, "one", { mime: "audio/webm" });
  await studioCall(host, { action: "state", recording: false }, { Cookie: cookie });
  const hostPoll = await (await fetch(`${base}/api/studio?${q(host)}`, { headers: { "X-Peer-Token": host.token, Cookie: cookie } })).json();
  assert.equal(hostPoll.recording, false); assert.deepEqual(hostPoll.uploads.map(u => [u.name, u.kind, u.bytes, u.done]), [["Sam (UK)", "track", 3, 0]]);
  // Guest leaves and the host ends the room; the already-recorded track can still be completed.
  assert.equal((await studioCall(guest, { action: "leave" })).status, 200);
  assert.equal((await studioCall(host, { action: "leave" }, { Cookie: cookie })).status, 200);
  assert.equal((await upload(guest, take, "track", 1, "two")).status, 200);
  assert.equal((await upload(guest, take, "track", 2, "", { final: "1" })).status, 200);
  const [folder] = readdirSync(root); const file = readdirSync(join(root, folder)).find(f => f.startsWith("guest-"));
  assert.equal(readFileSync(join(root, folder, file), "utf8"), "onetwo");
  // A take id from another room cannot be reused.
  assert.equal((await studioCall(host, { action: "state", recording: true, takeId: "not-a-take" }, { Cookie: cookie })).status, 410);
});

test("guests' status reports reach only the host, and Cloudflare TURN credentials are generated server-side", async t => {
  const { base, cookie, host, guest } = await studio(t);
  const q = (who, extra = {}) => new URLSearchParams({ roomId: who.roomId, peerId: who.peerId, ...extra });
  const report = { v: 1, recording: true, chunks: 7, mic: "live", platform: "iPhone · Safari" };
  await fetch(`${base}/api/studio?${q(guest, { status: JSON.stringify(report) })}`, { headers: { "X-Peer-Token": guest.token } });
  const seen = await (await fetch(`${base}/api/studio?${q(host)}`, { headers: { "X-Peer-Token": host.token, Cookie: cookie } })).json();
  const g = seen.peers.find(p => p.role === "guest"); assert.deepEqual(JSON.parse(g.report), report); assert.ok(g.reportAge >= 0);
  const guestView = await (await fetch(`${base}/api/studio?${q(guest)}`, { headers: { "X-Peer-Token": guest.token } })).json();
  assert.ok(guestView.peers.every(p => !("report" in p)), "guests do not see other participants' reports");
  await fetch(`${base}/api/studio?${q(guest, { status: "x".repeat(1600) })}`, { headers: { "X-Peer-Token": guest.token } });
  const after = await (await fetch(`${base}/api/studio?${q(host)}`, { headers: { "X-Peer-Token": host.token, Cookie: cookie } })).json();
  assert.deepEqual(JSON.parse(after.peers.find(p => p.role === "guest").report), report, "oversized reports are ignored");

  const { iceConfiguration, resetTurnCache } = await import("../lib/room-service.ts");
  resetTurnCache(); let calls = 0, request;
  const fetcher = async (url, init) => { calls++; request = { url, init }; return new Response(JSON.stringify({ iceServers: [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] }, { urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:53?transport=udp", "turns:turn.cloudflare.com:5349?transport=tcp", "turns:turn.cloudflare.com:443?transport=tcp"], username: "u", credential: "c" }] }), { status: 201 }); };
  const env = { CLOUDFLARE_TURN_KEY_ID: "key123", CLOUDFLARE_TURN_API_TOKEN: "secret", fetcher };
  const config = await iceConfiguration(env); await iceConfiguration(env);
  assert.equal(calls, 1, "credentials are cached"); assert.equal(config.relay, "configured");
  assert.equal(request.url, "https://rtc.live.cloudflare.com/v1/turn/keys/key123/credentials/generate-ice-servers"); assert.equal(request.init.headers.Authorization, "Bearer secret");
  assert.ok(config.iceServers.flatMap(s => s.urls).every(u => !/:53(\?|$)/.test(u)), "port 53 URLs are removed");
  assert.ok(config.iceServers.flatMap(s => s.urls).includes("turns:turn.cloudflare.com:5349?transport=tcp"), "port 5349 is kept");
  resetTurnCache();
  const down = await iceConfiguration({ ...env, fetcher: async () => new Response("no", { status: 500 }) });
  assert.equal(down.relay, "unavailable"); assert.ok(down.iceServers.length, "falls back to STUN when Cloudflare is unreachable");
});

test("a guest who cannot start their microphone can tell the host why, but only with a valid invitation", async t => {
  const { base, cookie, host } = await studio(t);
  const post = data => fetch(`${base}/api/studio`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(data) });
  const report = "Device: iOS · Safari\nSummary: The microphone is blocked for this website.\nProblem: site-blocked — NotAllowedError";
  assert.equal((await post({ action: "diagnose", roomId: host.roomId, invite: "0".repeat(64), name: "Ana", report })).status, 403, "wrong invitation is refused");
  assert.equal((await post({ action: "diagnose", roomId: host.roomId, invite: host.invite, name: "Ana", report })).status, 200);
  assert.equal((await post({ action: "diagnose", roomId: host.roomId, invite: host.invite, name: "Ana", report: "" })).status, 400);
  const q = new URLSearchParams({ roomId: host.roomId, peerId: host.peerId });
  const seen = await (await fetch(`${base}/api/studio?${q}`, { headers: { "X-Peer-Token": host.token, Cookie: cookie } })).json();
  assert.equal(seen.attempts.length, 1); assert.equal(seen.attempts[0].name, "Ana"); assert.match(seen.attempts[0].report, /Summary: The microphone is blocked/);
});
