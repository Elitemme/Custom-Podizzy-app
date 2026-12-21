import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createHostAuth } from "./auth.mjs";
import { openDatabase } from "./database.mjs";
import { handleStudioRequest } from "./generated/lib/room-service.js";
import { createUploadHandler } from "./uploads.mjs";
import { attachRelay } from "./relay.mjs";
import { createFinals } from "./finals.mjs";
import { createHelp } from "./help.mjs";
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2" };

export function createStudioServer(options) {
  const production = options.production ?? process.env.NODE_ENV === "production";
  const publicOrigin = options.origin ? new URL(options.origin).origin : null;
  const guestOrigin = options.guestOrigin ? new URL(options.guestOrigin).origin : null;
  const hostOrigin = options.hostOrigin ? new URL(options.hostOrigin).origin : null;
  if (guestOrigin && (!guestOrigin.startsWith('https://') || !hostOrigin || !['localhost', '127.0.0.1'].includes(new URL(hostOrigin).hostname))) throw new Error('Guest mode requires an HTTPS guest address and a local host address.');
  if (production && (!publicOrigin || !publicOrigin.startsWith("https://"))) throw new Error("Production hosting requires a public HTTPS origin.");
  const auth = createHostAuth(options.accessKey, production), db = options.database || openDatabase(options.databasePath || "./data/studio.sqlite");
  const staticRoot = resolve(options.staticRoot || fileURLToPath(new URL("../dist/", import.meta.url)));
  const recordingsDir = resolve(options.recordingsDir || "./recordings"), handleUpload = createUploadHandler({ db, root: recordingsDir });
  const appDir = resolve(options.appRoot || fileURLToPath(new URL("../", import.meta.url)));
  const help = createHelp({ builtInDir: options.helpDir || join(appDir, "help"), customDir: options.helpCustomDir || join(appDir, "help-custom"), db });
  const finals = createFinals({ db, root: recordingsDir, appRoot: appDir });
  const limits = new Map();
  function limited(key, maximum, window = 60000) { const now = Date.now(), found = limits.get(key); const item = found && found.expires > now ? found : { count: 0, expires: now + window }; item.count++; limits.set(key, item); return item.count > maximum; }
  const cleanup = setInterval(() => { const now = Date.now(); for (const [key, value] of limits) if (value.expires < now) limits.delete(key); db.sql.prepare("DELETE FROM rooms WHERE expires < ?").run(now); }, 60000); cleanup.unref();
  const security = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "Permissions-Policy": "camera=(self), microphone=(self), display-capture=()", "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'", ...(production ? { "Strict-Transport-Security": "max-age=31536000" } : {}) };
  const server = createServer(async (req, res) => {
    Object.entries(security).forEach(([k, v]) => res.setHeader(k, v));
    const json = (code, value, extra = {}) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra }); res.end(JSON.stringify(value)); };
    try {
      const isLocalHost = !!hostOrigin && req.headers.host === new URL(hostOrigin).host && !req.headers['cf-connecting-ip'] && !req.headers['cf-ray'];
      if (guestOrigin && !isLocalHost && req.headers.host !== new URL(guestOrigin).host) { json(421, { error: 'Open the studio using its host or guest address.' }); return; }
      const origin = guestOrigin ? (isLocalHost ? hostOrigin : guestOrigin) : publicOrigin || `http://${req.headers.host || "localhost"}`;
      const url = new URL(req.url || "/", origin);
      // Name the live-audio relay's WebSocket address explicitly (older Safari doesn't treat 'self' as covering wss:).
      res.setHeader("Content-Security-Policy", security["Content-Security-Policy"].replace("connect-src 'self'", `connect-src 'self' ${origin.replace(/^http/, "ws")}`));
      if (url.pathname === "/api/health" && req.method === "GET") { json(200, { ok: true, app: "custom-podcast-studio" }); return; }
      if (url.pathname.startsWith("/api/")) {
        const headers = new Headers(); for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        // No external identity headers are trusted: only our signed host cookie.
        if (!["GET", "POST"].includes(req.method)) { json(405, { error: "Method not allowed." }); return; }
        if (req.method === "POST" && headers.get("Origin") && headers.get("Origin") !== origin) { json(403, { error: "This request must come from your studio." }); return; }
        const address = req.socket.remoteAddress || "unknown";
        if (limited(`api:${address}`, 3000)) { json(429, { error: "Please wait a moment before trying again." }); return; }
        if (url.pathname === "/api/upload") {
          if (req.method !== "POST") { json(405, { error: "Method not allowed." }); return; }
          await handleUpload(req, url, headers, guestOrigin && !isLocalHost ? null : auth.identity(headers), json); return;
        }
        let body;
        if (req.method === "POST") { const chunks = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > 45000) { json(413, { error: "Request too large." }); req.resume(); return; } chunks.push(chunk); } body = Buffer.concat(chunks); }
        const localIdentity = guestOrigin && !isLocalHost ? null : auth.identity(headers);
        if (url.pathname === "/api/auth/me" && req.method === "GET") { json(200, { authenticated: !!localIdentity, brand: options.brand || "Custom Podcast", creator: options.creator || "James Jazz", guestOrigin, hostOnlyLocal: !!guestOrigin && !isLocalHost, relayConfigured: (!!options.turnKeyId && !!options.turnApiToken) || (!!options.iceServers && /turns?:/i.test(options.iceServers)), ...(localIdentity ? { recordingsDir } : {}) }); return; }
        if (url.pathname === "/api/auth/login" && req.method === "POST") {
          if (guestOrigin && !isLocalHost) { json(403, { error: 'Host sign-in is available only on the host computer at localhost.' }); return; }
          if (limited(`login:${address}`, 12, 300000)) { json(429, { error: "Too many sign-in attempts. Wait five minutes and try again." }); return; }
          let data; try { data = JSON.parse(body.toString()); } catch { json(400, { error: "Invalid sign-in request." }); return; }
          if (!auth.verifyCode(data.accessKey)) { json(401, { error: "That host access code is not correct." }); return; }
          json(200, { ok: true }, { "Set-Cookie": auth.signInCookie() }); return;
        }
        if (url.pathname === "/api/auth/logout" && req.method === "POST") { json(200, { ok: true }, { "Set-Cookie": auth.signOutCookie() }); return; }
        // Help & support centre: reading is open to everyone (guests too); editing and the reports inbox are host-only.
        if (url.pathname === "/api/help" || url.pathname.startsWith("/api/help/")) {
          let data = {}; if (req.method === "POST") { try { data = JSON.parse(body.toString() || "{}"); } catch { json(400, { error: "Invalid request." }); return; } }
          const parts = url.pathname.split("/").slice(3), host = !!localIdentity;
          try {
            if (req.method === "GET" && !parts.length) { json(200, { articles: url.searchParams.get("q") ? help.search(url.searchParams.get("q")) : help.list({ includeHidden: host && url.searchParams.get("all") === "1" }), host, customFolder: host ? help.customDir : undefined }); return; }
            if (parts[0] === "report" && req.method === "POST") { json(200, help.report(data, { identity: localIdentity })); return; }
            if (parts[0] === "reports") {
              if (!host) { json(401, { error: "Sign in as the host on this computer." }); return; }
              if (req.method === "GET" && parts.length === 1) { json(200, { reports: help.reports() }); return; }
              if (req.method === "POST" && parts[1]) { json(200, help.updateReport(parts[1], data)); return; }
            }
            if (parts[0] === "article" && parts[1]) {
              if (req.method === "GET") { const article = help.get(parts[1], { includeHidden: host && url.searchParams.get("all") === "1" }); if (!article) { json(404, { error: "That help article doesn’t exist (it may have been renamed)." }); return; } json(200, article); return; }
              if (!host) { json(401, { error: "Only the host can edit help articles." }); return; }
              if (req.method === "POST") { json(200, data.action === "delete" ? (help.remove(parts[1]), { ok: true }) : data.action === "revert" ? help.revert(parts[1]) ?? { ok: true } : help.save(parts[1], data)); return; }
            }
            json(404, { error: "Not found." }); return;
          } catch (error) { json(error.status || 400, { error: error instanceof Error ? error.message : "Request failed." }); return; }
        }
        // Finished files (final mix / final video): host only, on this computer.
        if (url.pathname === "/api/final" || url.pathname === "/api/final/file") {
          let data = {}; if (req.method === "POST") { try { data = JSON.parse(body.toString() || "{}"); } catch { json(400, { error: "Invalid request." }); return; } }
          const take = finals.takeFor(req.method === "POST" ? data.take : url.searchParams.get("take"), localIdentity);
          if (!take) { json(localIdentity ? 404 : 401, { error: localIdentity ? "Recording not found." : "Sign in as the host on this computer." }); return; }
          if (url.pathname === "/api/final/file") { if (req.method !== "GET") { json(405, { error: "Method not allowed." }); return; } finals.serveFile(take, url.searchParams.get("name") || "", req, res); return; }
          if (req.method === "POST") { try { if (data.what === "video") finals.startVideo(take); else if (data.what === "mix") finals.startMix(take); else throw new Error("Unknown job."); } catch (error) { json(409, { error: error.message, ...finals.status(take) }); return; } }
          json(200, finals.status(take)); return;
        }
        if (url.pathname !== "/api/studio") { json(404, { error: "Not found." }); return; }
        const request = new Request(url, { method: req.method, headers, ...(body ? { body } : {}) });
        const answer = await handleStudioRequest(request, { DB: db, RTC_ICE_SERVERS_JSON: options.iceServers, CLOUDFLARE_TURN_KEY_ID: options.turnKeyId, CLOUDFLARE_TURN_API_TOKEN: options.turnApiToken, fetcher: options.fetcher }, { userId: localIdentity });
        res.writeHead(answer.status, Object.fromEntries(answer.headers)); res.end(Buffer.from(await answer.arrayBuffer())); return;
      }
      if (!["GET", "HEAD"].includes(req.method)) { json(405, { error: "Method not allowed." }); return; }
      let pathname; try { pathname = decodeURIComponent(url.pathname); } catch { json(400, { error: "Invalid URL." }); return; }
      if (pathname.includes("\0") || pathname.split("/").some(p => p.startsWith("."))) { json(404, { error: "Not found." }); return; }
      let filename = resolve(staticRoot, "." + pathname);
      if (!filename.startsWith(staticRoot + sep) && filename !== staticRoot) { json(404, { error: "Not found." }); return; }
      try { if (!(await stat(filename)).isFile()) filename = resolve(staticRoot, "index.html"); }
      catch { if (extname(pathname)) { json(404, { error: "Not found." }); return; } filename = resolve(staticRoot, "index.html"); }
      const content = await readFile(filename); res.writeHead(200, { "Content-Type": types[extname(filename)] || "application/octet-stream", "Cache-Control": filename.includes(`${sep}assets${sep}`) ? "public, max-age=31536000, immutable" : "no-cache" }); res.end(req.method === "HEAD" ? undefined : content);
    } catch (error) { console.error("Studio request failed:", error instanceof Error ? error.message : "unknown error"); if (!res.headersSent) json(500, { error: "The studio could not complete that request." }); else res.end(); }
  });
  server.relay = attachRelay(server, { db, auth, guestOrigin, hostOrigin, publicOrigin });
  server.requestTimeout = 120000; server.headersTimeout = 15000; server.maxHeadersCount = 100;
  server.once("close", () => { clearInterval(cleanup); if (!options.database) db.close(); });
  return server;
}
