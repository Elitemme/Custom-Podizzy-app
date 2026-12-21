import { createHash, timingSafeEqual } from "node:crypto";

// Live-audio relay through the studio server itself. Guests already reach this server through the
// Cloudflare tunnel (HTTP + WebSocket), so relaying audio here needs no extra account or service and
// works even when a direct browser-to-browser call can't connect between two networks.
//
// Protocol (WebSocket at /api/relay):
//   client → server text   {"t":"auth","roomId","peerId","token"}          (first message, within 10 s)
//   server → client text   {"t":"ready","index":n}  then {"t":"peers","peers":{peerId:index}} whenever it changes
//   client → server binary [0x01][audio payload ≤ MAX_AUDIO bytes]          (≈ every 40 ms)
//   server → client binary [0x01][sender index][audio payload]
// Only the RFC 6455 subset browsers use is implemented: masked client frames, text/binary/close/ping/pong.

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const MAX_MESSAGE = 16 * 1024, MAX_AUDIO = 4096, MAX_PER_ROOM = 8, MAX_TOTAL = 64, MAX_FRAMES_PER_SECOND = 60, BACKPRESSURE = 128 * 1024;
const hex = value => createHash("sha256").update(value).digest("hex");

export function encodeFrame(opcode, payload) {
  const length = payload.length;
  const header = length < 126 ? Buffer.from([0x80 | opcode, length]) : length < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  if (length >= 126) { header[0] = 0x80 | opcode; if (length < 65536) { header[1] = 126; header.writeUInt16BE(length, 2); } else { header[1] = 127; header.writeBigUInt64BE(BigInt(length), 2); } }
  return Buffer.concat([header, payload]);
}

/** Incremental parser for masked client frames. Calls onMessage(opcode, payload) for complete messages. */
export function createParser(onMessage, onProtocolError) {
  let buffer = Buffer.alloc(0), fragments = [], fragmentOpcode = 0, fragmentSize = 0;
  return chunk => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    while (buffer.length >= 2) {
      const fin = (buffer[0] & 0x80) !== 0, opcode = buffer[0] & 0x0f, masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f, offset = 2;
      if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
      else if (length === 127) { if (buffer.length < 10) return; const big = buffer.readBigUInt64BE(2); if (big > BigInt(MAX_MESSAGE)) return onProtocolError(1009); length = Number(big); offset = 10; }
      if (!masked) return onProtocolError(1002);
      if (length > MAX_MESSAGE) return onProtocolError(1009);
      if (buffer.length < offset + 4 + length) return;
      const mask = buffer.subarray(offset, offset + 4), payload = Buffer.allocUnsafe(length), data = buffer.subarray(offset + 4, offset + 4 + length);
      for (let i = 0; i < length; i++) payload[i] = data[i] ^ mask[i & 3];
      buffer = buffer.subarray(offset + 4 + length);
      if (opcode >= 0x8) { if (!fin || length > 125) return onProtocolError(1002); onMessage(opcode, payload); continue; }
      if (opcode !== 0) { if (fragments.length) return onProtocolError(1002); fragmentOpcode = opcode; }
      else if (!fragments.length) return onProtocolError(1002);
      fragments.push(payload); fragmentSize += length;
      if (fragmentSize > MAX_MESSAGE) return onProtocolError(1009);
      if (fin) { const message = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments); fragments = []; fragmentSize = 0; onMessage(fragmentOpcode, message); }
    }
  };
}

export function attachRelay(server, { db, auth, guestOrigin, hostOrigin, publicOrigin }) {
  const rooms = new Map(); // roomId → { conns: Map<peerId, conn>, indexes: Map<peerId, number>, next: number }
  let total = 0;
  const stats = { forwarded: 0, dropped: 0 };

  function reject(socket, status, text) {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  }
  function send(conn, opcode, payload) { if (!conn.closed && conn.socket.writable) conn.socket.write(encodeFrame(opcode, payload)); }
  function sendJson(conn, value) { send(conn, 0x1, Buffer.from(JSON.stringify(value))); }
  function close(conn, code = 1000, reason = "") {
    if (conn.closed) return; conn.closed = true;
    try { const body = Buffer.alloc(2 + Buffer.byteLength(reason)); body.writeUInt16BE(code, 0); body.write(reason, 2); conn.socket.write(encodeFrame(0x8, body)); } catch { /* socket already gone */ }
    conn.socket.end(); setTimeout(() => conn.socket.destroy(), 1000).unref();
  }
  function broadcastPeers(room) {
    const peers = Object.fromEntries([...room.conns.keys()].map(id => [id, room.indexes.get(id)]));
    for (const conn of room.conns.values()) sendJson(conn, { t: "peers", peers });
  }
  function leave(conn) {
    if (conn.counted) { total--; conn.counted = false; }
    const room = conn.roomId && rooms.get(conn.roomId);
    if (room && room.conns.get(conn.peerId) === conn) { room.conns.delete(conn.peerId); broadcastPeers(room); if (!room.conns.size) rooms.delete(conn.roomId); }
  }
  function authenticate(conn, message) {
    let data; try { data = JSON.parse(message.toString()); } catch { return close(conn, 1008, "Invalid auth"); }
    const { roomId, peerId, token } = data || {};
    if (data?.t !== "auth" || typeof roomId !== "string" || typeof peerId !== "string" || typeof token !== "string" || !/^[a-f0-9]{32}$/.test(roomId) || !/^[a-f0-9]{32}$/.test(peerId) || token.length !== 64) return close(conn, 1008, "Invalid auth");
    const now = Date.now(), room = db.sql.prepare("SELECT ended, expires FROM rooms WHERE id = ?").get(roomId), peer = db.sql.prepare("SELECT * FROM peers WHERE id = ? AND room_id = ?").get(peerId, roomId);
    const valid = room && !room.ended && room.expires > now && peer && timingSafeEqual(Buffer.from(hex(token)), Buffer.from(peer.token_hash));
    if (!valid || (peer.role === "host" && peer.user_id !== conn.identity) || peer.last_seen < now - 120000) return close(conn, 4003, "Not allowed");
    let state = rooms.get(roomId);
    if (!state) { state = { conns: new Map(), indexes: new Map(), next: 1 }; rooms.set(roomId, state); }
    if (!state.conns.has(peerId) && state.conns.size >= MAX_PER_ROOM) return close(conn, 4029, "Room full");
    if (!state.indexes.has(peerId)) { if (state.next > 255) return close(conn, 4029, "Room full"); state.indexes.set(peerId, state.next++); }
    const previous = state.conns.get(peerId); if (previous) { previous.roomId = null; close(previous, 4001, "Replaced"); }
    Object.assign(conn, { roomId, peerId, index: state.indexes.get(peerId), authed: true });
    state.conns.set(peerId, conn); clearTimeout(conn.authTimer);
    sendJson(conn, { t: "ready", index: conn.index }); broadcastPeers(state);
  }
  function forward(conn, payload) {
    if (payload.length < 2 || payload[0] !== 0x01 || payload.length - 1 > MAX_AUDIO) return;
    const second = Math.floor(Date.now() / 1000);
    if (conn.second !== second) { conn.second = second; conn.frames = 0; }
    if (++conn.frames > MAX_FRAMES_PER_SECOND) { stats.dropped++; return; }
    const room = rooms.get(conn.roomId); if (!room) return;
    const out = Buffer.allocUnsafe(payload.length + 1); out[0] = 0x01; out[1] = conn.index; payload.copy(out, 2, 1);
    const frame = encodeFrame(0x2, out);
    for (const other of room.conns.values()) {
      if (other === conn || other.closed) continue;
      // A slow listener gets frames dropped rather than building up delay (or memory) for everyone.
      if (other.socket.writableLength > BACKPRESSURE) { stats.dropped++; continue; }
      other.socket.write(frame); stats.forwarded++;
    }
  }

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    const url = new URL(req.url || "/", "http://relay.invalid");
    if (url.pathname !== "/api/relay") return reject(socket, 404, "Not found");
    const isLocalHost = !!hostOrigin && req.headers.host === new URL(hostOrigin).host && !req.headers["cf-connecting-ip"] && !req.headers["cf-ray"];
    if (guestOrigin && !isLocalHost && req.headers.host !== new URL(guestOrigin).host) return reject(socket, 421, "Misdirected");
    const expectedOrigin = guestOrigin ? (isLocalHost ? hostOrigin : guestOrigin) : publicOrigin || `http://${req.headers.host || "localhost"}`;
    // Browsers always send Origin on WebSocket requests; checking it stops other websites connecting with a visitor's cookies.
    if (req.headers.origin !== expectedOrigin) return reject(socket, 403, "Forbidden");
    const key = req.headers["sec-websocket-key"];
    if (req.headers["sec-websocket-version"] !== "13" || typeof key !== "string" || !/websocket/i.test(req.headers.upgrade || "")) return reject(socket, 400, "Bad request");
    if (total >= MAX_TOTAL) return reject(socket, 503, "Busy");
    const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (v) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
    const identity = guestOrigin && !isLocalHost ? null : auth.identity(headers);
    socket.setNoDelay(true);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(key + GUID).digest("base64")}\r\n\r\n`);
    const conn = { socket, identity, authed: false, closed: false, alive: true, counted: true, roomId: null, peerId: null, index: 0, frames: 0, second: 0, authTimer: null };
    total++;
    conn.authTimer = setTimeout(() => { if (!conn.authed) close(conn, 1008, "Auth timeout"); }, 10000); conn.authTimer.unref();
    const parse = createParser((opcode, payload) => {
      conn.alive = true;
      if (opcode === 0x8) return close(conn, 1000);
      if (opcode === 0x9) return send(conn, 0xA, payload);
      if (opcode === 0xA) return;
      if (!conn.authed) return opcode === 0x1 ? authenticate(conn, payload) : close(conn, 1008, "Auth first");
      if (opcode === 0x2) forward(conn, payload);
    }, code => close(conn, code, "Protocol error"));
    socket.on("data", chunk => { if (!conn.closed) parse(chunk); });
    socket.on("close", () => { conn.closed = true; clearTimeout(conn.authTimer); leave(conn); });
    if (head?.length) parse(head);
  });

  // Keep-alive, and drop connections whose session ended or whose participant left.
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [roomId, room] of rooms) {
      const state = db.sql.prepare("SELECT ended, expires FROM rooms WHERE id = ?").get(roomId);
      for (const conn of [...room.conns.values()]) {
        const peer = db.sql.prepare("SELECT last_seen FROM peers WHERE id = ? AND room_id = ?").get(conn.peerId, roomId);
        if (!state || state.ended || state.expires < now || !peer || peer.last_seen < now - 120000) { close(conn, 4000, "Session ended"); continue; }
        if (!conn.alive) { conn.socket.destroy(); continue; }
        conn.alive = false; send(conn, 0x9, Buffer.alloc(0));
      }
    }
  }, 15000);
  timer.unref();

  const closeAll = () => { clearInterval(timer); for (const room of rooms.values()) for (const conn of room.conns.values()) { conn.socket.destroy(); } rooms.clear(); };
  const originalClose = server.close.bind(server);
  server.close = callback => { closeAll(); return originalClose(callback); };
  return { stats, rooms };
}
