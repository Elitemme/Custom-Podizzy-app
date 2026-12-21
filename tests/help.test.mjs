import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioServer } from "../server/app.mjs";
import { openDatabase } from "../server/database.mjs";
import { CATEGORIES, AUDIENCES, parseArticle, serializeArticle } from "../server/help.mjs";
const accessKey = "test-only-host-access-code-not-used-for-deployment-001";

async function studio(t) {
  const root = mkdtempSync(join(tmpdir(), "help-")), db = openDatabase(":memory:"), customDir = join(root, "help-custom");
  const server = createStudioServer({ accessKey, production: false, database: db, recordingsDir: join(root, "rec"), helpCustomDir: customDir });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data, headers = {}) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: JSON.stringify(data) });
  const get = (path, headers = {}) => fetch(base + path, { headers });
  const cookie = (await post("/api/auth/login", { accessKey })).headers.get("set-cookie").split(";")[0];
  return { base, post, get, cookie, customDir, db };
}

test("every built-in article is well formed, and every internal link points at a real article", () => {
  const dir = new URL("../help/", import.meta.url), files = readdirSync(dir).filter(f => f.endsWith(".md")), ids = new Set(files.map(f => f.slice(0, -3)));
  assert.ok(files.length >= 30, `found ${files.length} articles`);
  for (const file of files) {
    const text = readFileSync(new URL(file, dir), "utf8"), a = parseArticle(text, file.slice(0, -3));
    assert.match(text, /^---\n/, `${file} has front matter`);
    const raw = Object.fromEntries(/^---\n([\s\S]*?)\n---/.exec(text)[1].split("\n").map(l => l.split(/:\s*/, 2)));
    assert.ok(CATEGORIES.includes(raw.category), `${file}: category "${raw.category}"`);
    assert.ok(AUDIENCES.includes(raw.audience), `${file}: audience "${raw.audience}"`);
    assert.ok(a.title && a.title !== a.id && a.summary.length > 10 && a.body.length > 200, `${file} has a title, summary and body`);
    for (const [, target] of a.body.replace(/`[^`\n]*`/g, "").matchAll(/\]\(#help\/([^)]+)\)/g)) assert.ok(ids.has(target), `${file} links to missing article "${target}"`);
  }
  const again = parseArticle(serializeArticle({ title: "T", category: "Troubleshooting", audience: "guest", summary: "S\nnewline", keywords: "k", order: 3, body: "## Hi\nthere" }), "x");
  assert.deepEqual([again.title, again.category, again.audience, again.summary, again.order, again.body.trim()], ["T", "Troubleshooting", "guest", "S newline", 3, "## Hi\nthere"]);
});

test("help is public to read and search; editing is for the host only", async t => {
  const { post, get, cookie, customDir } = await studio(t);
  const list = await (await get("/api/help")).json();
  assert.ok(list.articles.length >= 30); assert.equal(list.host, false);
  assert.ok(list.articles.every(a => !("body" in a)), "list has no bodies");
  const article = await (await get("/api/help/article/trouble-echo")).json();
  assert.equal(article.source, "built-in"); assert.match(article.body, /headphones/i);
  const found = await (await get("/api/help?q=echo%20headphones")).json();
  assert.equal(found.articles[0].id, "trouble-echo", found.articles.map(a => a.id).join());
  assert.equal((await get("/api/help/article/..%2F..%2Fpackage")).status, 404, "no path traversal");
  assert.equal((await get("/api/help/article/NOPE")).status, 404);

  assert.equal((await post("/api/help/article/trouble-echo", { title: "x", body: "y" })).status, 401, "guests can't edit");
  assert.equal((await post("/api/help/article/trouble-echo", { action: "delete" })).status, 401, "guests can't hide");
  assert.equal(existsSync(customDir), false);

  // Host edits a built-in article: guests see the edit straight away.
  const saved = await post("/api/help/article/trouble-echo", { title: "Echo fixed for good", category: "Troubleshooting", audience: "everyone", summary: "New summary", keywords: "boom", body: "## Wear headphones\nIt works." }, { Cookie: cookie });
  assert.equal(saved.status, 200);
  const edited = await (await get("/api/help/article/trouble-echo")).json();
  assert.deepEqual([edited.title, edited.source], ["Echo fixed for good", "edited"]);
  assert.ok(existsSync(join(customDir, "trouble-echo.md")));
  assert.equal((await (await get("/api/help?q=boom")).json()).articles[0].id, "trouble-echo", "search uses edited keywords");

  // New article; bad ids and empty text are refused.
  assert.equal((await post("/api/help/article/Bad..Id", { title: "x", body: "y" }, { Cookie: cookie })).status, 400);
  assert.equal((await post("/api/help/article/empty-one", { title: "x", body: "  " }, { Cookie: cookie })).status, 400);
  assert.equal((await post("/api/help/article/wifi-at-the-office", { title: "Office Wi-Fi", category: "Nonsense", body: "Use the guest network." }, { Cookie: cookie })).status, 200);
  const mine = await (await get("/api/help/article/wifi-at-the-office")).json();
  assert.deepEqual([mine.source, mine.category], ["custom", "For the host"], "unknown section falls back");

  // Hide and revert.
  assert.equal((await post("/api/help/article/guest-checklist", { action: "delete" }, { Cookie: cookie })).status, 200);
  assert.equal((await get("/api/help/article/guest-checklist")).status, 404, "hidden from everyone");
  assert.ok(!(await (await get("/api/help")).json()).articles.some(a => a.id === "guest-checklist"));
  assert.ok((await (await get("/api/help?all=1", { Cookie: cookie })).json()).articles.find(a => a.id === "guest-checklist").hidden, "host still sees it, marked hidden");
  assert.ok(!(await (await get("/api/help?all=1")).json()).articles.some(a => a.id === "guest-checklist"), "?all=1 does nothing for guests");
  assert.ok((await (await get("/api/help/article/guest-checklist?all=1", { Cookie: cookie })).json()).hidden, "host can open a hidden article (to show it again)");
  assert.equal((await get("/api/help/article/guest-checklist?all=1")).status, 404, "guests can't");
  assert.equal((await post("/api/help/article/guest-checklist", { action: "revert" }, { Cookie: cookie })).status, 200);
  assert.equal((await get("/api/help/article/guest-checklist")).status, 200, "revert brings it back");
  assert.equal((await post("/api/help/article/trouble-echo", { action: "revert" }, { Cookie: cookie })).status, 200);
  assert.equal((await (await get("/api/help/article/trouble-echo")).json()).source, "built-in");
  assert.equal((await post("/api/help/article/wifi-at-the-office", { action: "delete" }, { Cookie: cookie })).status, 200);
  assert.equal((await get("/api/help/article/wifi-at-the-office")).status, 404, "the host's own article is deleted");
});

test("a hand-dropped file in help-custom overrides the built-in article without a restart", async t => {
  const { get, customDir } = await studio(t);
  const { mkdirSync } = await import("node:fs"); mkdirSync(customDir, { recursive: true });
  writeFileSync(join(customDir, "welcome.md"), "---\ntitle: Hello from the host\ncategory: Getting started\naudience: everyone\nsummary: Custom welcome\n---\n\nHi!\n");
  const a = await (await get("/api/help/article/welcome")).json();
  assert.deepEqual([a.title, a.source, a.body.trim()], ["Hello from the host", "edited", "Hi!"]);
});

test("problem reports: guests need a real invitation or session; the host sees them in an inbox", async t => {
  const { post, get, cookie } = await studio(t);
  const host = await (await post("/api/studio", { action: "create", mode: "audio", title: "Help test", name: "James" }, { Cookie: cookie })).json();
  const guest = await (await post("/api/studio", { action: "join", roomId: host.roomId, invite: host.invite, name: "Sam", consent: true })).json();

  assert.equal((await post("/api/help/report", { message: "No room at all" })).status, 403, "anonymous reports are refused");
  assert.equal((await post("/api/help/report", { roomId: host.roomId, invite: "0".repeat(64), message: "Wrong invite" })).status, 403);
  assert.equal((await post("/api/help/report", { roomId: host.roomId, peerId: guest.peerId, token: "f".repeat(64), message: "Wrong token" })).status, 403);
  assert.equal((await post("/api/help/report", { roomId: host.roomId, invite: host.invite, message: "x" })).status, 400, "too short");

  assert.equal((await post("/api/help/report", { roomId: host.roomId, invite: host.invite, name: "Pre-join Pat", category: "Joining", message: "The Join button stays grey", details: "Device: iOS · Safari" })).status, 200);
  assert.equal((await post("/api/help/report", { roomId: host.roomId, peerId: guest.peerId, token: guest.token, name: "Sam", category: "Can’t hear someone", message: "I can't hear James" })).status, 200);
  assert.equal((await post("/api/help/report", { name: "James", category: "Other", message: "Note to self: test the relay" }, { Cookie: cookie })).status, 200);

  assert.equal((await get("/api/help/reports")).status, 401, "inbox is host-only");
  const { reports } = await (await get("/api/help/reports", { Cookie: cookie })).json();
  assert.equal(reports.length, 3);
  const pat = reports.find(r => r.name === "Pre-join Pat");
  assert.deepEqual([pat.role, pat.category, pat.status, pat.details], ["guest", "Joining", "open", "Device: iOS · Safari"]);
  assert.equal(reports.find(r => r.name === "James").role, "host");

  assert.equal((await post(`/api/help/reports/${pat.id}`, { status: "resolved", note: "Told them to tick the consent box" })).status, 401);
  assert.equal((await post(`/api/help/reports/${pat.id}`, { status: "resolved", note: "Told them to tick the consent box" }, { Cookie: cookie })).status, 200);
  const after = (await (await get("/api/help/reports", { Cookie: cookie })).json()).reports;
  assert.deepEqual([after.at(-1).id, after.at(-1).status, after.at(-1).note], [pat.id, "resolved", "Told them to tick the consent box"], "resolved reports sort last");
  assert.equal((await post("/api/help/reports/99999", { status: "resolved" }, { Cookie: cookie })).status, 400);

  // Rate limit per room.
  let last; for (let i = 0; i < 30; i++) last = await post("/api/help/report", { roomId: host.roomId, invite: host.invite, message: `Spam ${i}` });
  assert.equal(last.status, 429);
});
