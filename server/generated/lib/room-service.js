class ApiError extends Error {
    status;
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}
const response = (value, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
const id = () => crypto.randomUUID().replaceAll("-", "");
async function hash(value) { return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), b => b.toString(16).padStart(2, "0")).join(""); }
const clean = (value, fallback, max) => (typeof value === "string" ? value.trim().slice(0, max) : "") || fallback;
export const safeFolderName = (text) => text.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "podcast";
export const takeFolder = (created, title, takeId) => `${new Date(created).toISOString().replace(/[:.]/g, "-")}-${safeFolderName(title)}-${takeId.slice(0, 8)}`;
// Short-lived TURN credentials from Cloudflare Realtime TURN, cached until shortly before they expire.
// Docs: https://developers.cloudflare.com/realtime/turn/generate-credentials/
const TURN_TTL = 86400;
let turnCache = null;
export function resetTurnCache() { turnCache = null; }
async function cloudflareTurn(env) {
    const key = `${env.CLOUDFLARE_TURN_KEY_ID}`, now = Date.now();
    if (turnCache && turnCache.key === key && turnCache.expires > now)
        return turnCache.servers;
    const res = await (env.fetcher ?? fetch)(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(key)}/credentials/generate-ice-servers`, {
        method: "POST", headers: { Authorization: `Bearer ${env.CLOUDFLARE_TURN_API_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ ttl: TURN_TTL }), signal: AbortSignal.timeout(8000)
    });
    if (!res.ok)
        throw new Error(`Cloudflare TURN credentials failed (${res.status})`);
    const data = await res.json();
    const list = Array.isArray(data.iceServers) ? data.iceServers : data.iceServers ? [data.iceServers] : [];
    // Port 53 URLs are blocked by browsers and only cause timeouts.
    const servers = list.map(s => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter(u => !/:53(\?|$)/.test(u)) })).filter(s => s.urls.length);
    if (!servers.length)
        throw new Error("Cloudflare TURN returned no servers");
    turnCache = { key, expires: now + (TURN_TTL - 14 * 3600) * 1000, servers };
    return servers;
}
const hasRelay = (servers) => servers.some(s => (Array.isArray(s.urls) ? s.urls : [s.urls]).some(url => /^turns?:/i.test(url)));
export async function iceConfiguration(env) {
    if (env.CLOUDFLARE_TURN_KEY_ID && env.CLOUDFLARE_TURN_API_TOKEN) {
        try {
            const servers = await cloudflareTurn(env);
            return { iceServers: servers, relay: hasRelay(servers) ? "configured" : "direct" };
        }
        catch (error) {
            console.error(error instanceof Error ? error.message : "Cloudflare TURN failed");
            return { iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }], relay: "unavailable" };
        }
    }
    if (env.RTC_ICE_SERVERS_JSON) {
        const servers = JSON.parse(env.RTC_ICE_SERVERS_JSON);
        if (!Array.isArray(servers))
            throw new Error("Invalid ICE server configuration");
        if (!servers.every(s => s && (typeof s.urls === 'string' || Array.isArray(s.urls))))
            throw new Error('Invalid ICE server entries');
        return { iceServers: servers, relay: servers.some(s => (Array.isArray(s.urls) ? s.urls : [s.urls]).some((url) => /^turns?:/i.test(url))) ? "configured" : "direct" };
    }
    return { iceServers: [
            { urls: ["stun:stun.cloudflare.com:3478"] },
        ], relay: "direct" };
}
export async function handleStudioRequest(request, env, identity = { userId: null }) {
    try {
        const user = identity.userId;
        if (request.method === "POST") {
            const origin = request.headers.get("Origin");
            if (origin && origin !== new URL(request.url).origin)
                throw new ApiError("This request must come from your studio.", 403);
        }
        const url = new URL(request.url);
        if (!env.DB)
            throw new ApiError("Remote rooms are temporarily unavailable. Solo recording still works.", 503);
        const db = env.DB, now = Date.now();
        let body = {};
        if (request.method === "POST") {
            if (Number(request.headers.get("content-length")) > 45000)
                throw new ApiError("Request too large.", 413);
            const raw = await request.text();
            if (raw.length > 45000)
                throw new ApiError("Request too large.", 413);
            try {
                body = JSON.parse(raw);
            }
            catch {
                throw new ApiError("Invalid request.");
            }
            if (!body || Array.isArray(body) || typeof body !== "object")
                throw new ApiError("Invalid request.");
        }
        const action = request.method === "GET" ? (url.searchParams.get("action") || "poll") : body.action;
        if (action === "create") {
            if (!user)
                throw new ApiError("Sign in as a host to create a session.", 401);
            const count = await db.prepare("SELECT count(*) AS n FROM rooms WHERE owner_id = ? AND expires > ? AND ended = 0").bind(user, now).first();
            if ((count?.n ?? 0) >= 5)
                throw new ApiError("End one of your existing sessions before creating another.", 429);
            const roomId = id(), peerId = id(), invite = randomToken(), token = randomToken();
            const title = clean(body.title, "Untitled session", 100), name = clean(body.name, "Host", 40), mode = body.mode === "audio" ? "audio" : "video";
            await db.batch([
                db.prepare("DELETE FROM rooms WHERE expires < ?").bind(now),
                db.prepare("INSERT INTO rooms (id, owner_id, invite_hash, title, mode, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(roomId, user, await hash(invite), title, mode, now, now + 43200000),
                db.prepare("INSERT INTO peers (id, room_id, user_id, token_hash, name, role, consent, last_seen) VALUES (?, ?, ?, ?, ?, 'host', 1, ?)").bind(peerId, roomId, user, await hash(token), name, now),
            ]);
            return response({ roomId, peerId, token, invite, title, mode, role: "host" }, 201);
        }
        const roomId = typeof body.roomId === "string" ? body.roomId : url.searchParams.get("roomId");
        if (!roomId || !/^[a-f0-9]{32}$/.test(roomId))
            throw new ApiError("Invalid session link.");
        const room = await db.prepare("SELECT * FROM rooms WHERE id = ?").bind(roomId).first();
        if (!room || room.expires < now || room.ended)
            throw new ApiError("This session has ended or the invitation has expired.", 410);
        if (action === "inspect" || action === "join" || action === "diagnose") {
            const invite = typeof body.invite === "string" ? body.invite : "";
            if (invite.length !== 64 || await hash(invite) !== room.invite_hash)
                throw new ApiError("This invitation is not valid.", 403);
            if (action === "inspect")
                return response({ title: room.title, mode: room.mode });
            if (action === "diagnose") {
                // A guest who cannot get their microphone working tells the host why (plain text, no secrets).
                const recent = await db.prepare("SELECT count(*) AS n FROM join_attempts WHERE room_id = ? AND created > ?").bind(roomId, now - 600000).first();
                if ((recent?.n ?? 0) >= 30)
                    throw new ApiError("Too many reports. Try again in a few minutes.", 429);
                const text = typeof body.report === "string" ? body.report.slice(0, 2000) : "";
                if (!text)
                    throw new ApiError("Invalid report.");
                await db.prepare("INSERT INTO join_attempts (room_id, name, report, created) VALUES (?, ?, ?, ?)").bind(roomId, clean(body.name, "Guest", 40), text, now).run();
                return response({ ok: true });
            }
            if (body.consent !== true)
                throw new ApiError("Agree to the recording notice before joining.");
            if (room.recording)
                throw new ApiError("Recording is in progress. Ask the host to stop recording before you join.", 409);
            const host = await db.prepare("SELECT id FROM peers WHERE room_id = ? AND role = 'host' AND last_seen > ?").bind(roomId, now - 60000).first();
            if (!host)
                throw new ApiError("The host is offline. Ask them to open the session first.", 409);
            const peerId = id(), token = randomToken(), name = clean(body.name, "Guest", 40);
            const inserted = await db.prepare("INSERT INTO peers (id, room_id, user_id, token_hash, name, role, consent, last_seen) SELECT ?, ?, ?, ?, ?, 'guest', 1, ? WHERE (SELECT count(*) FROM peers WHERE room_id = ? AND last_seen > ?) < 4 AND (SELECT recording FROM rooms WHERE id = ?) = 0").bind(peerId, roomId, user || "guest:" + id(), await hash(token), name, now, roomId, now - 30000, roomId).run();
            if (!inserted.meta.changes)
                throw new ApiError("The session is full or recording has just started.", 409);
            return response({ roomId, peerId, token, title: room.title, mode: room.mode, role: "guest" }, 201);
        }
        const peerId = typeof body.peerId === "string" ? body.peerId : url.searchParams.get("peerId");
        const token = request.headers.get("X-Peer-Token") ?? "";
        const peer = await db.prepare("SELECT * FROM peers WHERE id = ? AND room_id = ?").bind(peerId ?? "", roomId).first();
        if (!peer || (peer.role === "host" && peer.user_id !== user) || token.length !== 64 || await hash(token) !== peer.token_hash)
            throw new ApiError("Reconnect to the session to continue.", 403);
        if (action === "config")
            return response(await iceConfiguration(env));
        if (action === "poll") {
            const after = Math.max(0, Number(url.searchParams.get("after")) || 0);
            // Participants piggy-back a small status report (recording, upload, mic, link) on each poll so the host can see problems.
            const status = url.searchParams.get("status");
            if (status && status.length <= 1500)
                await db.prepare("UPDATE peers SET last_seen = ?, report = ?, report_at = ? WHERE id = ?").bind(now, status, now, peer.id).run();
            else if (now - peer.last_seen > 5000)
                await db.prepare("UPDATE peers SET last_seen = ? WHERE id = ?").bind(now, peer.id).run();
            const [people, signals] = await db.batch([
                db.prepare("SELECT id, name, role, consent, report, report_at FROM peers WHERE room_id = ? AND last_seen > ? ORDER BY role DESC, id").bind(roomId, now - 30000),
                db.prepare("SELECT id, sender, kind, payload FROM messages WHERE room_id = ? AND recipient = ? AND id > ? ORDER BY id LIMIT 150").bind(roomId, peer.id, after),
            ]);
            const attempts = peer.role === "host" ? (await db.prepare("SELECT id, name, report, created FROM join_attempts WHERE room_id = ? AND created > ? ORDER BY id DESC LIMIT 6").bind(roomId, now - 3600000).run()).results : undefined;
            const uploads = peer.role === "host" && room.take_id ? (await db.prepare("SELECT peer_id AS peerId, name, role, kind, bytes, done, updated FROM uploads WHERE take_id = ? ORDER BY role DESC, name, kind").bind(room.take_id).run()).results : undefined;
            const peers = people.results.map(p => { const { report, report_at, ...rest } = p; return peer.role === "host" ? { ...rest, report, reportAge: typeof report_at === "number" ? now - report_at : null } : rest; });
            return response({ peers, signals: signals.results, recording: !!room.recording, take: room.take_id, now: Date.now(), title: room.title, mode: room.mode, ...(uploads ? { uploads } : {}), ...(attempts ? { attempts } : {}) });
        }
        if (action === "signal") {
            if (!["offer", "answer", "ice"].includes(String(body.kind)))
                throw new ApiError("Invalid connection message.");
            const recipientId = clean(body.recipient, "", 32);
            const recipient = await db.prepare("SELECT id FROM peers WHERE id = ? AND room_id = ? AND last_seen > ?").bind(recipientId, roomId, now - 30000).first();
            if (!recipient)
                throw new ApiError("This participant has left.", 410);
            const payload = JSON.stringify(body.payload);
            if (!payload || payload.length > 32000)
                throw new ApiError("Invalid connection data.");
            const recent = await db.prepare("SELECT count(*) AS n FROM messages WHERE sender = ? AND created > ?").bind(peer.id, now - 60000).first();
            if ((recent?.n ?? 0) > 250)
                throw new ApiError("Connection updates are arriving too quickly.", 429);
            await db.batch([
                db.prepare("DELETE FROM messages WHERE room_id = ? AND created < ?").bind(roomId, now - 300000),
                db.prepare("INSERT INTO messages (room_id, sender, recipient, kind, payload, created) VALUES (?, ?, ?, ?, ?, ?)").bind(roomId, peer.id, recipientId, body.kind, payload, now),
            ]);
            return response({ ok: true });
        }
        if (action === "state") {
            if (peer.role !== "host" || room.owner_id !== user)
                throw new ApiError("Only the host can control this session.", 403);
            if (body.recording !== true) {
                await db.prepare("UPDATE rooms SET recording = 0 WHERE id = ?").bind(roomId).run();
                return response({ ok: true });
            }
            if (body.takeId === undefined) {
                await db.prepare("UPDATE rooms SET recording = 1 WHERE id = ?").bind(roomId).run();
                return response({ ok: true });
            }
            const takeId = typeof body.takeId === "string" ? body.takeId : "";
            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(takeId))
                throw new ApiError("Invalid take.");
            const existing = await db.prepare("SELECT room_id, folder FROM takes WHERE id = ?").bind(takeId).first();
            if (existing && existing.room_id !== roomId)
                throw new ApiError("Invalid take.");
            const folder = existing?.folder ?? takeFolder(now, room.title, takeId);
            await db.batch([
                ...(existing ? [] : [db.prepare("INSERT INTO takes (id, room_id, folder, title, created) VALUES (?, ?, ?, ?, ?)").bind(takeId, roomId, folder, room.title, now)]),
                db.prepare("UPDATE rooms SET recording = 1, take_id = ? WHERE id = ?").bind(takeId, roomId),
            ]);
            return response({ ok: true, take: takeId, folder });
        }
        if (action === "leave") {
            if (peer.role === "host")
                await db.prepare("UPDATE rooms SET ended = 1, recording = 0 WHERE id = ?").bind(roomId).run();
            // Keep the peer row (marked absent) so a participant can finish delivering an already-recorded track.
            await db.prepare("UPDATE peers SET last_seen = 0 WHERE id = ?").bind(peer.id).run();
            return response({ ok: true });
        }
        throw new ApiError("Unknown action.");
    }
    catch (error) {
        if (error instanceof ApiError)
            return response({ error: error.message }, error.status);
        console.error("Studio request failed", error instanceof Error ? error.message : "Unknown error");
        return response({ error: "The studio could not complete this request. Please try again." }, 500);
    }
}
