import test from "node:test";
import assert from "node:assert/strict";
import { TrackUploader } from "../lib/uploader.ts";
import { Recording, takeBlob } from "../lib/recordings.ts";

const creds = { roomId: "a".repeat(32), peerId: "b".repeat(32), token: "c".repeat(64) };
const ok = (body = {}) => new Response(JSON.stringify({ ok: true, ...body }), { status: 200 });
const fail = (status, body = {}) => new Response(JSON.stringify(body), { status });

test("uploader retries through network drops and delivers chunks in order", async () => {
  const sent = [], states = []; let drops = 2;
  const fetcher = async (url, init) => {
    const q = new URL(url, "http://x").searchParams;
    if (drops-- > 0) throw new TypeError("network down");
    sent.push([q.get("kind"), q.get("seq"), q.get("final"), init.body ? await init.body.text() : null, q.get("mime"), q.get("startedAt")]);
    return ok();
  };
  const up = new TrackUploader(creds, "take-1", s => states.push(s), { fetcher, delay: async () => {} });
  up.begin("track", "audio/webm;codecs=opus", 1000);
  up.push("track", 0, new Blob(["A"])); up.push("track", 1, new Blob(["B"])); up.finish("track", 2);
  await up.settled();
  assert.deepEqual(sent, [["track", "0", null, "A", "audio/webm;codecs=opus", "1000"], ["track", "1", null, "B", null, null], ["track", "2", "1", null, null, null]]);
  assert.ok(states.some(s => s.retrying), "retrying state is reported"); const last = up.state();
  assert.equal(last.finished, true); assert.equal(last.pendingChunks, 0); assert.equal(last.sentBytes, 2); assert.equal(last.error, null);
});

test("uploader skips chunks the host already has and stops with a clear error when refused", async () => {
  const seen = [];
  const skip = new TrackUploader(creds, "t", () => {}, { delay: async () => {}, fetcher: async url => { const seq = new URL(url, "http://x").searchParams.get("seq"); seen.push(seq); return seq === "0" ? fail(409, { expected: 2 }) : ok(); } });
  skip.begin("track", "audio/webm", 0); skip.push("track", 0, new Blob(["A"])); skip.push("track", 1, new Blob(["B"])); skip.push("track", 2, new Blob(["C"])); skip.finish("track", 3);
  await skip.settled(); assert.deepEqual(seen, ["0", "2", "3"]); assert.equal(skip.state().finished, true);

  const refused = new TrackUploader(creds, "t", () => {}, { delay: async () => {}, fetcher: async () => fail(410, { error: "This recording is no longer accepting uploads." }) });
  refused.begin("track", "audio/webm", 0); refused.push("track", 0, new Blob(["A"])); await refused.settled();
  assert.match(refused.state().error, /no longer accepting.*My recordings/);
});

class MockRecorder extends EventTarget {
  static isTypeSupported(type) { return type.includes("webm"); }
  static all = [];
  constructor(stream, options) { super(); this.stream = stream; this.options = options; this.state = "inactive"; this.mimeType = options.mimeType; MockRecorder.all.push(this); }
  start() { this.state = "recording"; }
  chunk(text) { this.ondataavailable?.({ data: new Blob([text], { type: this.mimeType }) }); }
  stop() { this.state = "inactive"; this.chunk("end"); queueMicrotask(() => this.dispatchEvent(new Event("stop"))); }
}
class MockStream { constructor(tracks = []) { this.tracks = tracks; } getAudioTracks() { return this.tracks.filter(t => t.kind === "audio"); } getVideoTracks() { return this.tracks.filter(t => t.kind === "video"); } getTracks() { return this.tracks; } }

test("a guest records only their own untouched mic and camera, and every chunk is handed to the uploader", async () => {
  globalThis.window = {}; globalThis.MediaRecorder = MockRecorder; globalThis.MediaStream = MockStream; MockRecorder.all = [];
  const mic = { kind: "audio", readyState: "live" }, cam = { kind: "video", readyState: "live" };
  const pushed = [], finished = [], begun = [];
  const uploader = { begin: (k, m, at) => begun.push([k, m, at]), push: (k, seq, blob) => pushed.push([k, seq, blob.size]), finish: (k, n) => finished.push([k, n]) };
  const rec = new Recording({ mode: "video", title: "Guest", resolution: 720, sources: () => [], onWarning: () => {}, mix: false, own: new MockStream([mic, cam]), uploader, clockOffset: () => 5000 });
  const before = Date.now(); await rec.start();
  assert.deepEqual(MockRecorder.all.map(r => r.stream.tracks.map(t => t.kind)), [["audio"], ["video", "audio"]], "raw mic track and camera+mic, no mixing");
  assert.equal(MockRecorder.all[0].options.audioBitsPerSecond, 160000);
  assert.deepEqual(begun.map(b => b[0]), ["track", "track-video"]); assert.ok(begun[0][2] >= before + 5000, "start time is shifted to the host clock");
  MockRecorder.all[0].chunk("aa"); MockRecorder.all[1].chunk("vvvv");
  const take = await rec.stop();
  assert.deepEqual(take.tracks.map(t => t.kind), ["track", "track-video"]);
  assert.deepEqual(pushed, [["track", 0, 2], ["track-video", 0, 4], ["track", 1, 3], ["track-video", 1, 3]]);
  assert.deepEqual(finished, [["track", 2], ["track-video", 2]]);
  assert.equal(await (await takeBlob(take, "track")).text(), "aaend", "the guest keeps a local copy too");
});

test("phones/Safari use one recorder per person, and recorder options step down when a browser rejects them", async () => {
  globalThis.window = {}; globalThis.MediaStream = MockStream;
  class PickyRecorder extends MockRecorder { constructor(stream, options) { if (options.audioBitsPerSecond || options.videoBitsPerSecond) throw new DOMException("bitrate unsupported", "NotSupportedError"); super(stream, options); this.mimeType = ""; } }
  globalThis.MediaRecorder = PickyRecorder; MockRecorder.all = [];
  const mic = { kind: "audio", readyState: "live" }, cam = { kind: "video", readyState: "live" }, begun = [], pushed = [];
  const uploader = { begin: (k, m) => begun.push([k, m]), push: (k, seq, blob) => pushed.push([k, seq, blob.type]), finish() {} };
  const rec = new Recording({ mode: "video", title: "Phone", resolution: 720, sources: () => [], onWarning: () => {}, mix: false, own: new MockStream([mic, cam]), uploader, singleRecorder: true });
  await rec.start();
  assert.deepEqual(MockRecorder.all.map(r => r.stream.tracks.map(t => t.kind)), [["video", "audio"]], "one recorder: camera + mic together");
  assert.equal(MockRecorder.all[0].options.mimeType, "video/webm;codecs=vp8,opus", "kept the format after dropping the bitrate");
  MockRecorder.all[0].ondataavailable({ data: new Blob(["v"], { type: "video/mp4" }) });
  const take = await rec.stop();
  assert.deepEqual(take.tracks.map(t => [t.kind, t.mime]), [["track-video", "video/mp4"]], "mime is learned from the data when the recorder reports none");
  assert.deepEqual(begun, [["track-video", "video/webm;codecs=vp8,opus"]]); assert.equal(pushed[0][2], "video/mp4");
});
