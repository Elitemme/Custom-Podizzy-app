import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// In-app Help & support centre.
// Articles are Markdown files with a small front-matter block. Built-in articles ship in help/; the host's edits and
// new articles live in help-custom/ and override built-in ones with the same id. Files are read on every request, so an
// edit is visible to guests immediately (no new app version needed).

export const CATEGORIES = ["Getting started", "The studio, part by part", "Files and recordings", "How it works", "Troubleshooting", "For the host"];
export const AUDIENCES = ["everyone", "host", "guest"];
const ID = /^[a-z0-9][a-z0-9-]{1,60}$/, MAX_BODY = 100 * 1024;
const hex = value => createHash("sha256").update(value).digest("hex");
const same = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function parseArticle(text, id) {
  const meta = { title: id, category: "For the host", audience: "everyone", summary: "", keywords: "", order: 100, hidden: false };
  let body = text.replace(/^﻿/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(body);
  if (match) {
    for (const line of match[1].split(/\r?\n/)) { const m = /^([a-z]+):\s*(.*)$/.exec(line.trim()); if (m) meta[m[1]] = m[2].trim(); }
    body = body.slice(match[0].length);
  }
  meta.order = Number(meta.order) || 100; meta.hidden = meta.hidden === true || meta.hidden === "true";
  if (!CATEGORIES.includes(meta.category)) meta.category = "For the host";
  if (!AUDIENCES.includes(meta.audience)) meta.audience = "everyone";
  return { id, ...meta, body };
}
export function serializeArticle(a) {
  const clean = v => String(v ?? "").replace(/[\r\n]+/g, " ").trim();
  return `---\ntitle: ${clean(a.title)}\ncategory: ${clean(a.category)}\naudience: ${clean(a.audience)}\nsummary: ${clean(a.summary)}\nkeywords: ${clean(a.keywords)}\norder: ${Number(a.order) || 100}\n${a.hidden ? "hidden: true\n" : ""}---\n\n${String(a.body ?? "").replace(/\r\n/g, "\n").trim()}\n`;
}

export function createHelp({ builtInDir, customDir, db }) {
  const builtIn = resolve(builtInDir), custom = resolve(customDir);
  const read = (dir, id) => { const path = join(dir, `${id}.md`); return existsSync(path) ? { article: parseArticle(readFileSync(path, "utf8"), id), updated: statSync(path).mtimeMs } : null; };
  const ids = dir => existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith(".md")).map(f => f.slice(0, -3)).filter(id => ID.test(id)) : [];

  function get(id, { includeHidden = false } = {}) {
    if (!ID.test(id || "")) return null;
    const mine = read(custom, id), base = read(builtIn, id), pick = mine ?? base;
    if (!pick || (pick.article.hidden && !includeHidden)) return null;
    return { ...pick.article, source: mine ? (base ? "edited" : "custom") : "built-in", updated: pick.updated };
  }
  function list({ includeHidden = false } = {}) {
    const all = [...new Set([...ids(builtIn), ...ids(custom)])].map(id => {
      const mine = read(custom, id), base = read(builtIn, id), pick = mine ?? base, { body, ...meta } = pick.article;
      return { ...meta, source: mine ? (base ? "edited" : "custom") : "built-in", updated: pick.updated, words: body.split(/\s+/).filter(Boolean).length };
    }).filter(a => includeHidden || !a.hidden);
    return all.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.order - b.order || a.title.localeCompare(b.title));
  }
  /** Full-text search: every word must appear in the title, summary, keywords or body. */
  function search(query) {
    const words = String(query || "").toLowerCase().split(/\s+/).filter(w => w.length > 1).slice(0, 8); if (!words.length) return [];
    return list().map(meta => { const a = get(meta.id), title = a.title.toLowerCase(), hay = `${title} ${a.summary} ${a.keywords} ${a.body}`.toLowerCase();
      if (!words.every(w => hay.includes(w))) return null;
      const score = words.reduce((s, w) => s + (title.includes(w) ? 5 : 0) + (`${a.keywords} ${a.summary}`.toLowerCase().includes(w) ? 3 : 0) + Math.min(5, hay.split(w).length - 1), 0);
      // Snippet from plain text (links reduced to their words), starting and ending on whole words.
      const plain = a.body.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/^\s*(#+|>|\d+\.|[-*])\s+/gm, "").replace(/[*`|]/g, "").replace(/\s+/g, " ").trim();
      const at = plain.toLowerCase().indexOf(words[0]);
      let snippet = a.summary;
      if (at >= 0) { const from = at > 60 ? plain.lastIndexOf(" ", at - 50) + 1 : 0, to = plain.indexOf(" ", at + 120); snippet = `${from > 0 ? "…" : ""}${plain.slice(from, to < 0 ? undefined : to)}${to < 0 ? "" : "…"}`; }
      return { ...meta, score, snippet };
    }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 20);
  }
  function save(id, data) {
    if (!ID.test(id || "")) throw new Error("Use a short id of lowercase letters, numbers and dashes (e.g. echo-on-calls).");
    const title = String(data.title || "").trim(), body = String(data.body || "");
    if (!title || title.length > 120) throw new Error("Give the article a title (up to 120 characters).");
    if (!body.trim() || Buffer.byteLength(body) > MAX_BODY) throw new Error("The article needs some text (up to 100 KB).");
    mkdirSync(custom, { recursive: true });
    const path = join(custom, `${id}.md`), temp = `${path}.tmp`;
    writeFileSync(temp, serializeArticle({ ...data, title, body, category: CATEGORIES.includes(data.category) ? data.category : "For the host", audience: AUDIENCES.includes(data.audience) ? data.audience : "everyone" }));
    renameSync(temp, path); return get(id);
  }
  /** Hide an article. A built-in one is hidden with a marker file in help-custom/ (revert brings it back). */
  function remove(id) {
    if (!ID.test(id || "")) throw new Error("Unknown article.");
    const base = read(builtIn, id);
    if (base) { mkdirSync(custom, { recursive: true }); writeFileSync(join(custom, `${id}.md`), serializeArticle({ ...base.article, hidden: true })); }
    else rmSync(join(custom, `${id}.md`), { force: true });
  }
  function revert(id) { if (!ID.test(id || "")) throw new Error("Unknown article."); rmSync(join(custom, `${id}.md`), { force: true }); return get(id); }

  // ---- Problem reports ----
  const recent = new Map();
  function report(data, { identity }) {
    const now = Date.now(), message = String(data.message || "").trim().slice(0, 4000), details = String(data.details || "").slice(0, 4000);
    if (message.length < 3) throw new Error("Describe what happened in a few words.");
    let role = "host", roomId = null;
    if (!identity) {
      // Guests must hold a valid invitation or session token, so the public guest link can't be used for spam.
      roomId = typeof data.roomId === "string" && /^[a-f0-9]{32}$/.test(data.roomId) ? data.roomId : null;
      const room = roomId && db.sql.prepare("SELECT invite_hash, expires FROM rooms WHERE id = ?").get(roomId);
      const byInvite = room && typeof data.invite === "string" && data.invite.length === 64 && same(hex(data.invite), room.invite_hash);
      const peer = room && typeof data.peerId === "string" && db.sql.prepare("SELECT token_hash FROM peers WHERE id = ? AND room_id = ?").get(data.peerId, roomId);
      const byToken = peer && typeof data.token === "string" && data.token.length === 64 && same(hex(data.token), peer.token_hash);
      if (!room || room.expires < now - 86400000 || !(byInvite || byToken)) { const e = new Error("Open Help from your invitation link to send a report."); e.status = 403; throw e; }
      role = "guest";
    }
    const key = roomId || "host", times = (recent.get(key) || []).filter(t => t > now - 3600000);
    if (times.length >= 30) { const e = new Error("Too many reports in the last hour. Please try again later."); e.status = 429; throw e; }
    times.push(now); recent.set(key, times);
    const result = db.sql.prepare("INSERT INTO reports (created, name, role, room_id, category, message, details, status, note, updated) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', '', ?)")
      .run(now, String(data.name || "Someone").trim().slice(0, 60) || "Someone", role, roomId, String(data.category || "Other").slice(0, 60), message, details, now);
    return { ok: true, id: Number(result.lastInsertRowid) };
  }
  const reports = () => db.sql.prepare("SELECT * FROM reports ORDER BY status = 'resolved', created DESC LIMIT 200").all();
  function updateReport(id, data) {
    const status = data.status === "resolved" ? "resolved" : "open", note = String(data.note ?? "").slice(0, 2000);
    const changed = db.sql.prepare("UPDATE reports SET status = ?, note = ?, updated = ? WHERE id = ?").run(status, note, Date.now(), Number(id)).changes;
    if (!changed) throw new Error("Report not found."); return { ok: true };
  }
  return { list, get, search, save, remove, revert, report, reports, updateReport, customDir: custom };
}
