import test from "node:test";
import assert from "node:assert/strict";
import { Recording, listTakes, takeBlob, extension, supportedMime } from "../lib/recordings.ts";

class MockRecorder extends EventTarget {
  static isTypeSupported(type) { return type.includes("webm"); }
  constructor(stream, options) { super(); this.state = "inactive"; this.mimeType = options.mimeType; }
  start(slice) { assert.equal(slice, 2000); this.state = "recording"; }
  pause() { this.state = "paused"; }
  resume() { this.state = "recording"; }
  chunk(text) { this.ondataavailable?.({ data: new Blob([text], { type: this.mimeType }) }); }
  stop() { this.state = "inactive"; this.chunk("final"); queueMicrotask(() => this.dispatchEvent(new Event("stop"))); }
}
const created = [];
class TrackedRecorder extends MockRecorder { constructor(...args) { super(...args); created.push(this); } }
class MockAudio {
  state = "running";
  async resume() {}
  async close() { this.state = "closed"; }
  createMediaStreamDestination() { return { stream: { getAudioTracks: () => [{ kind: "audio" }] } }; }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
  createDynamicsCompressor() { const p = () => ({ value: 0 }); return { threshold: p(), knee: p(), ratio: p(), attack: p(), release: p(), connect() {}, disconnect() {} }; }
}
globalThis.window = { AudioContext: MockAudio }; globalThis.MediaRecorder = TrackedRecorder;
test("audio stops only after the final chunk is saved and can be downloaded when storage is unavailable", async () => {
  const warnings = [], recording = new Recording({ mode: "audio", title: "Test episode", resolution: 720, sources: () => [{ id: "me", name: "Host", stream: { getAudioTracks: () => [{ readyState: "live" }] } }], onWarning: message => warnings.push(message) });
  await recording.start(); const native = created.at(-1); native.chunk("first"); native.chunk("second");
  recording.pause(); assert.equal(native.state, "paused"); recording.resume(); assert.equal(native.state, "recording");
  recording.marker("Intro"); const finished = await recording.stop();
  assert.equal(finished.status, "complete"); assert.equal(finished.temporary, true); assert.equal(finished.markers[0].label, "Intro");
  assert.ok(warnings[0].includes("Download")); assert.equal(await (await takeBlob(finished, "audio")).text(), "firstsecondfinal");
  assert.equal((await listTakes()).find(t => t.id === finished.id).bytes, "firstsecondfinal".length);
  assert.equal(recording.active, false); assert.equal((await recording.stop()).id, finished.id);
});
test("browser-supported format selection and correct export extensions", () => {
  assert.equal(supportedMime("audio"), "audio/webm;codecs=opus"); assert.equal(extension("audio/mp4", "audio"), "m4a"); assert.equal(extension("video/mp4", "video"), "mp4"); assert.equal(extension("audio/ogg", "audio"), "ogg");
});

test('host folder save includes all final audio chunks and preserves a browser copy', async () => {
  const chunks = [], events = [], inputs = [];
  const directory = { name: 'Podcast episodes', async getDirectoryHandle(name) {
    assert.ok(name.includes('Host-and-guest')); return { async getFileHandle(name) {
      assert.equal(name, 'audio.webm'); return { async createWritable() { return {
        async write(blob) { chunks.push(await blob.text()); events.push('write'); },
        async close() { events.push('close'); }, async abort() { events.push('abort'); }
      }; }};
    }};
  }};
  class MixingAudio extends MockAudio { createMediaStreamSource(stream) { inputs.push(stream.name); return super.createMediaStreamSource(stream); } }
  window.AudioContext = MixingAudio;
  const recording = new Recording({ mode: 'audio', title: 'Host and guest', resolution: 720, directory,
    sources: () => ['host', 'guest'].map(name => ({ id: name, name, stream: { name, getAudioTracks: () => [{ readyState: 'live' }] } })), onWarning() {} });
  try {
    await recording.start(); created.at(-1).chunk('conversation');
    const take = await recording.stop();
    assert.deepEqual(inputs.sort(), ['guest', 'host']);
    assert.deepEqual(chunks, ['conversation', 'final']);
    assert.deepEqual(events, ['write', 'write', 'close']);
    assert.equal(take.diskSaved, true);
    assert.equal(await (await takeBlob(take, 'audio')).text(), 'conversationfinal');
  } finally { window.AudioContext = MockAudio; }
});

test('disk full never claims a successful folder save and leaves the recording downloadable', async () => {
  const warnings = [];
  const directory = { async getDirectoryHandle() { return { async getFileHandle() { return { async createWritable() { return {
    async write() { throw new Error('disk full'); }, async close() { throw new Error('must not close'); }, async abort() {}
  }; }}; }}; }};
  const recording = new Recording({ mode: 'audio', title: 'Disk failure', resolution: 720, directory,
    sources: () => [{ id: 'me', name: 'Host', stream: { getAudioTracks: () => [{ readyState: 'live' }] } }], onWarning: message => warnings.push(message) });
  await recording.start(); created.at(-1).chunk('retained'); const take = await recording.stop();
  assert.equal(take.diskSaved, false);
  assert.ok(warnings.some(w => w.includes('computer-folder save failed')));
  assert.equal(await (await takeBlob(take, 'audio')).text(), 'retainedfinal');
});

test('video mode saves both the composite video and separate mixed audio to the host folder', async () => {
  const files = new Map(), closed = [];
  const directory = { async getDirectoryHandle() { return { async getFileHandle(name) {
    files.set(name, []); return { async createWritable() { return {
      async write(blob) { files.get(name).push(await blob.text()); }, async close() { closed.push(name); }, async abort() {}
    }; }};
  }}; }};
  const priorDocument = globalThis.document, priorStream = globalThis.MediaStream;
  const ctx = new Proxy({}, { get(target, key) { return target[key] || (() => {}); } });
  globalThis.document = { createElement: () => ({ getContext: () => ctx, captureStream: () => ({ getVideoTracks: () => [{ kind: 'video' }], getTracks: () => [{ stop() {} }] }) }) };
  globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks; } };
  const recording = new Recording({ mode: 'video', title: 'Video call', resolution: 720, directory,
    sources: () => [{ id: 'host', name: 'Host', stream: { getAudioTracks: () => [{ readyState: 'live' }] } }, { id: 'guest', name: 'Guest', stream: { getAudioTracks: () => [{ readyState: 'live' }] } }], onWarning() {} });
  try {
    await recording.start(); const recorders = created.slice(-2);
    for (const recorder of recorders) recorder.chunk('content');
    const take = await recording.stop();
    assert.equal(take.diskSaved, true); assert.deepEqual(closed.sort(), ['audio.webm', 'video.webm']);
    assert.equal(files.get('audio.webm').join(''), 'contentfinal');
    assert.equal(files.get('video.webm').join(''), 'contentfinal');
    assert.equal(await (await takeBlob(take, 'video')).text(), 'contentfinal');
  } finally { globalThis.document = priorDocument; globalThis.MediaStream = priorStream; }
});
