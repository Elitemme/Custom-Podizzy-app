import test from "node:test";
import assert from "node:assert/strict";
import { createStudioServer } from "../server/app.mjs";
import { openDatabase } from "../server/database.mjs";
import { createHostAuth } from "../server/auth.mjs";
import { handleStudioRequest } from "../lib/room-service.ts";
const accessKey = "test-only-host-access-code-not-used-for-deployment-001";

test("host-only controls and anonymous invited guests over the standalone HTTP server", async t => {
  const db = openDatabase(":memory:");
  const server = createStudioServer({ accessKey, production: false, database: db });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function post(path, data, cookie = "", headers = {}) { return fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: JSON.stringify(data) }); }
  const health = await fetch(base + "/api/health"); assert.equal(health.status, 200);
  assert.equal((await fetch(base + "/api/auth/me")).status, 200);
  const unauth = await post("/api/studio", { action: "create" }, "", { "oai-authenticated-user-id": "forged-owner" }); assert.equal(unauth.status, 401);
  assert.equal((await post("/api/auth/login", { accessKey: "wrong" })).status, 401);
  assert.equal((await post("/api/auth/login", { accessKey }, "", { Origin: "https://evil.test" })).status, 403);
  const login = await post("/api/auth/login", { accessKey }); assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0]; assert.ok(login.headers.get("set-cookie").includes("HttpOnly"));
  assert.equal((await (await fetch(base + "/api/auth/me", { headers: { Cookie: cookie } })).json()).authenticated, true);
  const room = await (await post("/api/studio", { action: "create", mode: "video", title: "Standalone episode", name: "James" }, cookie)).json(); assert.ok(room.invite);
  assert.equal((await post("/api/studio", { action: "inspect", roomId: room.roomId, invite: "wrong" })).status, 403);
  const info = await post("/api/studio", { action: "inspect", roomId: room.roomId, invite: room.invite }); assert.equal(info.status, 200); assert.equal((await info.json()).title, "Standalone episode");
  assert.equal((await post("/api/studio", { action: "join", roomId: room.roomId, invite: room.invite, consent: false })).status, 400);
  const join = await post("/api/studio", { action: "join", roomId: room.roomId, invite: room.invite, name: "Guest", consent: true }); assert.equal(join.status, 201); const guest = await join.json();
  const guestHeaders = { "X-Peer-Token": guest.token }, hostHeaders = { "X-Peer-Token": room.token };
  const query = new URLSearchParams({ action: "config", roomId: guest.roomId, peerId: guest.peerId });
  assert.equal((await fetch(base + "/api/studio?" + query)).status, 403);
  assert.equal((await fetch(base + "/api/studio?" + query, { headers: guestHeaders })).status, 200);
  const gBody = { roomId: guest.roomId, peerId: guest.peerId }, hBody = { roomId: room.roomId, peerId: room.peerId };
  assert.equal((await post("/api/studio", { action: "state", ...gBody, recording: true }, "", guestHeaders)).status, 403);
  assert.equal((await post("/api/studio", { action: "state", ...hBody, recording: true }, cookie, hostHeaders)).status, 200);
  assert.equal((await post("/api/studio", { action: "join", roomId: room.roomId, invite: room.invite, consent: true })).status, 409);
  assert.equal((await post("/api/studio", { action: "state", ...hBody, recording: false }, cookie, hostHeaders)).status, 200);
  assert.equal((await post("/api/studio", { action: "signal", ...hBody, recipient: guest.peerId, kind: "offer", payload: { type: "offer", sdp: "example" } }, cookie, hostHeaders)).status, 200);
  const polling = new URLSearchParams({ ...gBody, after: "0" }); const result = await (await fetch(base + "/api/studio?" + polling, { headers: guestHeaders })).json(); assert.equal(result.signals.length, 1);
  const page = await fetch(base + "/"); assert.equal(page.status, 200); assert.equal(page.headers.get("referrer-policy"), "no-referrer"); const html = await page.text(); assert.ok(!html.includes("chatgpt"));
  const script = html.match(/src="([^"]+\.js)"/)[1]; const js = await (await fetch(base + script)).text(); assert.ok(js.length > 10000); assert.ok(!js.includes("signin-with-chatgpt")); assert.ok(!js.includes(accessKey));
  assert.equal((await fetch(base + "/.env")).status, 404); assert.equal((await fetch(base + "/server/auth.mjs")).status, 404);
  assert.equal((await post("/api/studio", { action: "leave", ...hBody }, cookie, hostHeaders)).status, 200);
  assert.equal((await post("/api/studio", { action: "inspect", roomId: room.roomId, invite: room.invite })).status, 410);
});
test("host cookies survive restarts and invalidate when the host access code changes", () => {
  const first = createHostAuth(accessKey, true), cookie = first.signInCookie(); assert.ok(cookie.includes("Secure"));
  assert.equal(createHostAuth(accessKey, true).identity(new Headers({ Cookie: cookie })), "studio-owner");
  assert.equal(createHostAuth(accessKey + "rotated", true).identity(new Headers({ Cookie: cookie })), null);
  const value = cookie.split(";")[0]; assert.equal(first.identity(new Headers({ Cookie: value.slice(0, -4) + "fake" })), null);
  assert.throws(() => createHostAuth("weak"), /HOST_ACCESS_KEY/);
});
test("capacity and cross-room token isolation", async () => {
  const db = openDatabase(":memory:");
  async function api(body, peer, host = false) { const request = new Request("https://studio.test/api/studio", { method: "POST", headers: { "Content-Type": "application/json", ...(peer ? { "X-Peer-Token": peer.token } : {}) }, body: JSON.stringify({ ...(peer ? { roomId: peer.roomId, peerId: peer.peerId } : {}), ...body }) }); return handleStudioRequest(request, { DB: db }, { userId: host ? "owner" : null }); }
  try { const host = await (await api({ action: "create" }, null, true)).json();
    for (let i = 0; i < 3; i++) assert.equal((await api({ action: "join", roomId: host.roomId, invite: host.invite, consent: true })).status, 201);
    assert.equal((await api({ action: "join", roomId: host.roomId, invite: host.invite, consent: true })).status, 409);
    const other = await (await api({ action: "create" }, null, true)).json(); assert.equal((await api({ action: "signal", recipient: other.peerId, kind: "ice", payload: {} }, host, true)).status, 410);
  } finally { db.close(); }
});
