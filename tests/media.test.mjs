import test from "node:test";
import assert from "node:assert/strict";
import { acquireMedia, acquireRecordingMic, classifyMediaError, detectEnvironment, diagnosticText, MediaAccessError } from "../lib/media.ts";

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1",
  instagram: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0",
  iosWebview: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  androidWebview: "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  windowsChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  windowsEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
};
const env = (ua, extra = {}) => detectEnvironment({ userAgent: ua, platform: "", maxTouchPoints: 0, mediaDevices: { getUserMedia() {} } }, { isSecureContext: true, location: { origin: "https://x.trycloudflare.com" }, ...extra });
const err = (name, message = "") => Object.assign(new Error(message), { name });
const track = kind => ({ kind, stop() {} });
const stream = (...kinds) => ({ tracks: kinds.map(track), getTracks() { return this.tracks; }, getAudioTracks() { return this.tracks.filter(t => t.kind === "audio"); }, getVideoTracks() { return this.tracks.filter(t => t.kind === "video"); } });
const make = tracks => ({ tracks, getTracks() { return tracks; }, getAudioTracks() { return tracks.filter(t => t.kind === "audio"); }, getVideoTracks() { return tracks.filter(t => t.kind === "video"); } });
const opts = { mode: "video", processing: true, resolution: 720 };

test("device and browser detection, including in-app browsers that cannot use the microphone", () => {
  assert.deepEqual([env(UA.iphone).os, env(UA.iphone).browser, env(UA.iphone).inApp], ["iOS", "Safari", null]);
  assert.equal(env(UA.iphoneChrome).browser, "Chrome"); assert.equal(env(UA.iphoneChrome).inApp, null);
  assert.equal(env(UA.instagram).inApp, "Instagram"); assert.equal(env(UA.iosWebview).inApp, "another app"); assert.equal(env(UA.androidWebview).inApp, "another app");
  assert.equal(env(UA.android).inApp, null); assert.equal(env(UA.windowsEdge).browser, "Edge"); assert.equal(env(UA.macSafari).os, "macOS");
  assert.equal(detectEnvironment({ userAgent: UA.macSafari, platform: "MacIntel", maxTouchPoints: 5, mediaDevices: {} }, { isSecureContext: true }).os, "iOS", "iPad reporting as Mac");
});

test("THE 0.5.0 BUG: camera refused but microphone allowed still joins with the microphone (iPhone and laptop)", async () => {
  for (const ua of [UA.iphone, UA.windowsChrome]) {
    const calls = [];
    const gum = async c => { calls.push(Object.keys(c).join("+")); if (c.video) throw err("NotAllowedError", "Permission denied"); return stream("audio"); };
    const got = await acquireMedia(opts, env(ua), gum, make);
    assert.equal(got.stream.getAudioTracks().length, 1); assert.equal(got.stream.getVideoTracks().length, 0);
    assert.equal(got.cameraProblem.kind, "camera"); assert.match(got.cameraProblem.title, /camera/);
    assert.deepEqual(calls, ["audio+video", "audio", "video"], "asks for both, then mic alone, then camera alone (once: no repeated refused prompts)");
  }
});

test("camera busy or missing: mic-only; strict constraints relax step by step", async () => {
  let n = 0;
  const gum = async c => { n++; if (c.video) throw err("NotReadableError", "Could not start video source"); if (c.audio.deviceId) throw err("OverconstrainedError"); return stream("audio"); };
  const got = await acquireMedia({ ...opts, micId: "gone-device" }, env(UA.macChrome), gum, make);
  assert.equal(got.stream.getAudioTracks().length, 1); assert.equal(got.cameraProblem.code, "in-use");
  assert.ok(got.attempts.some(a => a.startsWith("mic {\"deviceId\"") && a.endsWith("OverconstrainedError")) && got.attempts.some(a => a.endsWith(": ok")), got.attempts.join(" | "));
  const both = await acquireMedia(opts, env(UA.macChrome), async () => stream("audio", "video"), make);
  assert.equal(both.cameraProblem, null); assert.deepEqual(both.attempts, ["camera+mic: ok"]);
});

test("microphone refusals are classified: operating system vs website vs dismissed prompt vs busy vs none", async () => {
  const fail = e => async () => { throw e; };
  const run = async (ua, e) => { try { await acquireMedia({ ...opts, mode: "audio" }, env(ua), fail(e), make); assert.fail("should throw"); } catch (x) { assert.ok(x instanceof MediaAccessError); return x.problem; } };
  const win = await run(UA.windowsChrome, err("NotAllowedError", "Permission denied by system"));
  assert.equal(win.code, "os-blocked"); assert.match(win.title, /Windows settings/); assert.ok(win.steps.some(s => /Let desktop apps access your microphone/.test(s)));
  const mac = await run(UA.macChrome, err("NotAllowedError", "Permission denied by system"));
  assert.equal(mac.code, "os-blocked"); assert.ok(mac.steps.some(s => /Privacy & Security → Microphone/.test(s)));
  assert.equal((await run(UA.macChrome, err("NotAllowedError", "Permission dismissed"))).code, "dismissed");
  const site = await run(UA.windowsEdge, err("NotAllowedError", "Permission denied"));
  assert.equal(site.code, "site-blocked"); assert.ok(site.steps.some(s => /address bar/.test(s)) && site.steps.some(s => /Let desktop apps/.test(s)), "laptop: website steps AND system steps");
  const ios = await run(UA.iphone, err("NotAllowedError", "The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission."));
  assert.equal(ios.code, "site-blocked"); assert.ok(ios.steps.some(s => /aA/.test(s)) && ios.steps.some(s => /Apps → Safari → Microphone/.test(s)) && ios.steps.some(s => /Screen Time/.test(s)));
  assert.ok((await run(UA.iphoneChrome, err("NotAllowedError", ""))).steps.some(s => /Apps → Chrome → turn Microphone on/.test(s)));
  assert.ok((await run(UA.android, err("NotAllowedError", "Permission denied"))).steps.some(s => /Android Settings → Apps → Chrome/.test(s)));
  assert.equal((await run(UA.windowsChrome, err("NotReadableError", "Could not start audio source"))).code, "in-use");
  assert.equal((await run(UA.windowsChrome, err("NotFoundError", "Requested device not found"))).code, "not-found");
});

test("in-app browsers and insecure pages are explained before the browser is even asked", async () => {
  let asked = false; const gum = async () => { asked = true; return stream("audio"); };
  for (const [e, code] of [[env(UA.instagram), "in-app"], [env(UA.macChrome, { isSecureContext: false }), "insecure"], [detectEnvironment({ userAgent: UA.macChrome }, { isSecureContext: true }), "unsupported"]]) {
    await assert.rejects(acquireMedia(opts, e, gum, make), x => x.problem.code === code);
  }
  assert.equal(asked, false);
  assert.match(classifyMediaError(err("NotAllowedError"), "microphone", env(UA.instagram)).steps[0], /Open in Safari/);
});

test("diagnostic text is useful and never includes the invitation secret", () => {
  const text = diagnosticText(env(UA.iphone), { microphone: "denied", error: "NotAllowedError: x" });
  assert.match(text, /iOS · Safari/); assert.match(text, /microphone: denied/); assert.doesNotMatch(text, /invite=|trycloudflare/);
});

test("without headphones the recording microphone must really cancel echo", async () => {
  const track = (echoCancellation, id) => ({ id, kind: "audio", stopped: false, stop() { this.stopped = true; }, getSettings: () => ({ deviceId: "mic1", echoCancellation }) });
  const of = t => ({ getAudioTracks: () => [t], getTracks: () => [t] }), wrap = tracks => of(tracks[0]);
  const live = track(true, "live"); let asked;
  const good = await acquireRecordingMic(live, { headphones: false, separate: true }, async c => { asked = c.audio; return of(track(true, "raw")); }, wrap);
  assert.deepEqual(asked.echoCancellation, { exact: true }, "required, not a wish the browser may drop"); assert.equal(asked.noiseSuppression, false);
  assert.equal(good.separate, true); assert.equal(good.echoRisk, false);
  const ignored = track(false, "raw"), fallback = await acquireRecordingMic(live, { headphones: false, separate: true }, async () => of(ignored), wrap);
  assert.equal(fallback.stream.getAudioTracks()[0].id, "live", "browser returned a mic without echo cancelling: use the live call's mic"); assert.equal(ignored.stopped, true); assert.equal(fallback.echoRisk, false);
  const refused = await acquireRecordingMic(live, { headphones: false, separate: true }, async () => { throw err("OverconstrainedError"); }, wrap);
  assert.equal(refused.separate, false); assert.equal(refused.echoRisk, false);
  assert.equal((await acquireRecordingMic(track(false, "live"), { headphones: false, separate: false }, null, wrap)).echoRisk, true, "nothing cancels echo: warn");
  const phones = await acquireRecordingMic(live, { headphones: true, separate: true }, async c => { asked = c.audio; return of(track(false, "raw")); }, wrap);
  assert.equal(asked.echoCancellation, false); assert.equal(phones.separate, true); assert.equal(phones.echoRisk, false);
});
