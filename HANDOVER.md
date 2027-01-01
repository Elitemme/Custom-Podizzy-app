# Custom Podcast Studio — Development Log Book

Living handover document. Every agent working on this project updates it **as they work** (owner's instruction, 31 Oct 2026), so the next agent can continue without re-deriving context. Newest log entries go at the top of section 9. Keep "Current state" (section 1) true at all times.

Project owner: James Jazz. Private, UNLICENSED. A copy of this file is kept in the claude.ai Project "Custom podcast app" (`claude/HANDOVER.md`). This in-repo copy is the source of truth and ships inside every ZIP.

---

## 1. Current state (keep this accurate)

- **Latest released: 0.9.0, released 6 Nov 2026** as `Custom-Podcast-Studio-0.9.0.zip` (SHA-256 given to the owner in chat). It adds the in-app **Help & support centre**: articles, host editing without new versions, and problem reports. Previous: **0.8.0, released 6 Nov 2026** as `Custom-Podcast-Studio-0.8.0.zip` (SHA-256 given to the owner in chat). Previous: **0.7.0, released 4 Nov 2026** as `Custom-Podcast-Studio-0.7.0.zip` (SHA-256 given to the owner in chat). Previous: **0.6.0, released 31 Oct 2026** as `Custom-Podcast-Studio-0.6.0.zip` (SHA-256 given to the owner in chat). Previous: **0.5.0** as `Custom-Podcast-Studio-0.5.0.zip` (the SHA-256 is given to the owner in chat; this file is inside the ZIP, so it cannot contain the ZIP's own hash). Previous: 0.4.0 (`810c24a0…`).
- **Next step: the owner reviews Help & support** (sidebar → Help & support), corrects any wording directly in the app, and records a real session with 0.9.0. If guests are confused, check **Problem reports** and fix or add an article; no new version is needed. Then, as before: **record a real session and listens to `final-mix.wav` / `final-video.mp4`** (not the `backup-call-*` files). Ask: do the voices sound natural, is there echo (headphones ticked?), does sync hold over a long take (check `final-mix.json` driftPpm and offsets), and does the final video's lip-sync look right. Earlier: field-test 0.7.0 (Canada–UK). Ask what the host's Guest status panel shows ("Connected via studio relay" / "Audio arriving (relay)") and how the delay feels. Field data still missing: real relay latency, echo without headphones, iPhone Safari worklet behaviour. Ask for the host's **Guest status** panel contents (screenshot) if anything fails. It shows live call/route, audio arriving, mic and track state per guest.
- **GitHub** (`jamesjazz055-cell/custom-podcast-studio`, private): main is still **0.2.0** (commit `840c6ed6…`). 0.3.0 and 0.4.0 are **not** pushed. The owner has not authorized pushing. Do not push without an explicit yes.
- **Owner's field test of 0.4.0 (31 Oct 2026) failed.** Host on a laptop (Chrome), guests in another country:
  1. A laptop guest could not join: the **Join button "stayed grey"**.
  2. An **iPhone/Safari** guest on a different Wi-Fi in another country joined, but the **host could not hear them**. After recording there was **no guest file, only the mixed track**, and the mix had no guest voice.
  3. Guests have **too few controls and too little guidance** once inside.
  - The owner's priority: **guest audio must reach the host.**
- What has been proven, only in the sandbox: real Chromium host and guest, guest through an HTTPS proxy standing in for the tunnel, fake devices. Per-person tracks were isolated, the upload survived an 8 s outage, and offsets were accurate to ~70 ms. **Never proven:** real devices, a real tunnel, cross-network WebRTC, Safari/iOS, long sessions.

## 2. Product goal and decisions

- Independent podcast studio for remote recording between Canada and the UK. Each person needs clear, full-quality audio (and optionally video). Hosts run it on their own computer (Windows/Mac). Guests join from a link on laptop or phone (iPhone/Android), with no account or email.
- The original root cause of bad audio was **recording the network call**. The fix, delivered in 0.4.0, is **local per-person recording uploaded to the host** (the "double-ender" approach). Keep it.
- No ChatGPT/OpenAI dependency. No paid services or accounts created without the owner's explicit approval. Render/managed hosting was abandoned in favour of the host computer plus a Cloudflare quick tunnel.
- Owner communication preferences: direct and candid; be precise about what was and wasn't tested; step-by-step setup; provide the latest file; create documents only when asked (this log book *was* asked for).

## 3. Source and recovery

- Working source (sandbox, may vanish): `/home/claude/src-in/custom-podcast-studio` (a local git repo used only for diffs; its baseline commit is 0.3.0).
- If the sandbox is gone, start from the newest ZIP the owner can attach, and verify `package.json` version plus the SHA-256 above.
- Build/test needs **Node 24**. In the sandbox it came from `npm pack node-linux-x64@24.22.2` (nodejs.org is blocked), located at `/home/claude/node24/package/bin`.
- Commands: `npm ci --include=dev`, `npm run check`, `npm run build`, `npm test`.
- Real-browser harness (sandbox only): `/home/claude/e2e/serve-and-run.sh <audio|video> <port>` with `run.cjs`, `proxy.mjs` (HTTPS stand-in for the tunnel on `https://127.0.0.1:8443`), `analyze.py` (per-file tone check) and fake tones `host.wav`/`guest.wav`. Sandbox quirks: use `--no-proxy-server` and `127.0.0.1`, not made-up hostnames (the agent proxy intercepts them), and `--disable-features=WebRtcHideLocalIpsWithMdns` with `RTC_ICE_SERVERS_JSON=[]`, because STUN and mDNS don't work here. **WebKit/Safari cannot be installed in the sandbox.**
- Packaging: zip `custom-podcast-studio/`, excluding `node_modules`, `.git`, `data`, `recordings`, `help-custom`, `.env` and `tools/*` (except `INSTALL-CLOUDFLARED.txt`), keeping exec bits on `.command` files. Include the rebuilt `dist/` and `server/generated/`.

## 4. Architecture

- **Node server** (`server/`): serves the UI, host auth (HMAC cookie), room signalling (polling), `/api/upload` for per-person tracks, SQLite (`node:sqlite`).
- **cloudflared quick tunnel**: gives guests an HTTPS address that forwards to `localhost:3000`. It is **not** a media relay.
- **WebRTC**: peer-to-peer live audio/video between browsers (the live call only). STUN only by default; no TURN unless the owner adds Cloudflare keys.
- **Studio audio relay (0.7.0)**: WebSocket `/api/relay` on the host server, through the same tunnel. Used per person whenever direct audio isn't arriving. Audio only, 16 kHz µ-law (`server/relay.mjs`, `lib/relay.ts`, `public/relay-worklet.js`).
- **Recording (0.8.0)**: each participant records a lossless WAV of their own mic (AudioWorklet, `track-pcm`, with timing checkpoints) plus a compressed backup and their camera (`MediaRecorder`). The server builds `final-mix.wav` (`server/mixer.mjs`) and, with ffmpeg, `final-video.mp4` (`server/finals.mjs`). Earlier note: each participant's `MediaRecorder` records their own mic (and camera). Chunks (~2 s) go to IndexedDB and are uploaded over HTTPS to the host's server, which appends them in order to `recordings/<take-folder>/<file>` and writes `session.json`. The host also records a mix and composite of what it receives over the call.

| File | Role |
|---|---|
| `src/studio.tsx` | Whole studio UI (host and guest), recording control, guest auto-record, delivery panel |
| `src/access.tsx` | Sign-in / guest-link screen |
| `lib/remote.ts` | WebRTC peers, polling signalling, clock-offset estimate, take/delivery info |
| `lib/room-service.ts` | Room/peer/take API (compiled to `server/generated/`) |
| `lib/recordings.ts` | `Recording`: mix, composite, own-track recorders, IndexedDB, folder writers |
| `lib/uploader.ts` | `TrackUploader`: ordered chunk upload with retry |
| `server/uploads.mjs` | `/api/upload`: auth, ordering, file append, `session.json` |
| `server/migrations/002-tracks.sql` | `takes`, `uploads` tables, `rooms.take_id` |
| `scripts/prepare-for-editing.mjs` | Optional ffmpeg step: aligned WAV/MP4 in `for-editing/` |
| `server/mixer.mjs`, `server/mix-worker.mjs`, `server/finals.mjs` | 0.8.0 final mix (`final-mix.wav`) and final video (`final-video.mp4`, via ffmpeg) |
| `help/*.md`, `server/help.mjs`, `src/help.tsx` | 0.9.0 Help & support centre: built-in articles, API, overlay UI. Host edits go in `help-custom/` (not shipped) |
| `server/migrations/005-reports.sql` | Problem reports table |

## 5. Configuration (.env on the host)

`HOST_ACCESS_KEY` (auto-generated), `DATABASE_PATH`, `RECORDINGS_DIR` (default `./recordings`), `RTC_ICE_SERVERS_JSON` (static ICE/TURN), `STUDIO_PUBLIC_URL` (stable tunnel, optional), plus launcher-controlled `PUBLIC_ORIGIN`, `STUDIO_HOST_ORIGIN`, `STUDIO_GUEST_ORIGIN`, `PORT=3000`, `LISTEN_HOST=127.0.0.1`. Never print or commit `.env`.

## 6. Security boundaries (do not weaken)

Host sign-in only at localhost in guest mode. Guests use invitation-token links (the token is hashed server-side). Uploads require the peer token. Host uploads also require the host cookie. Guests can't write the mix. Chunks are append-only, in order, and size-limited (16 MB). File paths are server-generated and checked to stay inside the recordings root.

## 7. Known limitations

WebM from browsers has no duration header and variable frame rate (use the prepare step for Premiere/Resolve). Offsets are clock-estimated. A guest's browser backup copy is tied to the current tunnel address. Pause is disabled in remote sessions. The quick tunnel address changes on restart. No cloud backup.

## 8. Open questions for the owner

- TURN relay: code support shipped in 0.5.0 (Cloudflare keys in `.env`). The owner has **not** yet created a Cloudflare TURN key. That is their decision and action (published price: first 1,000 GB/month free, then $0.05/GB). The START-HERE TURN setup section was not written this session (a doc edit was interrupted); add owner-facing setup steps in a future pass, verifying the current Cloudflare dashboard path first.
- Which laptop OS/browser did the failed guest use, and did they see a permission prompt? Unknown (reported only as "Join button stayed grey").

## 9. Log (newest first)

### 2026-12-31 21:40 — Final mix built from the same cleaned microphone as the call (agent: Claude)
- Owner's field test: `final-mix.wav` and `final-video.mp4` still had overlaid voices and echoes, while the call backup from the same session was clean but quieter.
- Cause: the final mix used a second, less processed microphone capture. In a Chromium test with loud speakers at both ends and simulated room reflections, the other person's voice was only 6–9 dB below the talker in that capture, even with echo cancelling required. In the live call's microphone it was 14–74 dB below.
- **Decision (replaces the 0.8.0 "separate raw capture"):** in a session, `acquireRecordingMic()` records the live call's own track, losslessly and before the network. Solo takes stay unprocessed. The headphones tick box is gone from the guest join window. "I wear headphones" is now "Record my microphone untouched", off by default; the old saved preference is ignored.
- Trade-off: voices have the browser's noise suppression and automatic volume, so they are a little less natural than a raw recording. The mix's bleed step (`server/bleed.mjs`) stays as a safety net.
- Test-method warning: correlating the final mix with a source voice shows false "copies", because the drift correction re-times each track. Measure leaks in the individual tracks.
- **Not verified:** real speakers and microphones, Safari/iPhone (their live microphone already had noise suppression and auto-gain off, and still does). Two devices in one room still pick each other up. Takes already recorded are not changed.

### 2026-12-28 23:45 — Doubled voices without headphones: recording mic and final mix (agent: Claude)
- Field report: in a real three-person episode, each headphone wearer was heard twice, 0.2–0.45 s late. The third person was on speakers.
- Cause: `recordingMic()` asked for `echoCancellation: true` with noise suppression and auto-gain off. Chromium 159 treats that as a wish and returned `echoCancellation: false`. The live-call microphone did cancel echo, so the call sounded fine.
- `lib/media.ts` `acquireRecordingMic()`: requires `{ exact: true }` without headphones, checks what came back, falls back to the live call's microphone, and warns when nothing cancels echo.
- `server/bleed.mjs`, used by `server/mixer.mjs`: finds moments when a microphone only holds a delayed copy of someone else's voice and turns it down 36 dB. It also leaves those moments out of the loudness measurement. `final-mix.json` has `bleedSeconds` per person. Bleed underneath a person who is talking is left alone.
- Measured in Chromium with a simulated speaker-to-mic path: leaked level −31 dB before, −73 dB after (also clean over the studio relay, which closes the 0.7.0 question for desktop Chromium).
- **Not verified:** real speakers and microphones, Windows/macOS browsers, Safari/iPhone. The version number and the ZIP are unchanged.
- Video stalls in the same episode are not addressed here.

### 2026-11-06 17:00 — 0.9.0 built, tested and packaged: Help & support centre (agent: Claude)
**What shipped:**
- `server/help.mjs`, `server/migrations/005-reports.sql`, and the `/api/help` routes in `server/app.mjs` (details in the 15:40 entry). Hosts can open hidden articles with `?all=1`, which makes "Show again" possible. Optional env `HELP_CUSTOM_DIR` (`server/index.mjs`).
- **37 built-in articles** in `help/`, in six sections: Getting started; The studio, part by part (every panel and screen); Files and recordings; How it works (recording, sync, relay, privacy); Troubleshooting (12 symptom-first fixes); For the host (owner guide to reports and editing). On-screen messages quoted in articles were checked against the code.
- `src/help.tsx`:
  - Full-screen overlay, so the studio and call stay mounted underneath.
  - Search (debounced, server-side), sections, audience badges. Visitors and guests don't see host articles unless they tick "Show articles for the host".
  - Article view with Copy link (uses the guest/tunnel origin).
  - Host: Edit (with preview), New article, Hide/Delete, Revert to original or Show again, Problem reports inbox (note, resolve or reopen, turn into article).
  - Report form with auto-attached `diagnosticText` (device, browser, page state, call routes, mic state, upload error; no tokens or links).
  - Safe Markdown subset: `##` headings, lists, numbered steps, `>` tip box, tables, code, bold/italic, links (`#help/id` internal, http(s) new tab, anything else rendered as text); no HTML is ever injected.
- Entry points:
  - Sidebar "Help & support", for guests too, even mid-call. For the host it shows an open-reports count badge (polled every 60 s) and opens the inbox when there are open reports.
  - The top-bar ? (now Help; the old tour is still under "A quick studio tour").
  - Sign-in screen "Help & how-to guides".
  - Join dialog "Help for guests".
  - Guest tips "Open Help" / "tell your host".
  - ProblemCard "Step-by-step help" (maps the problem code to an article).
  - "?" beside Finished files and Guest status.
  - `#help` / `#help/<id>` links, on load and on hashchange.
- Help never rewrites a guest's `#room=…&invite=…` address (it only writes `#help/…` when the hash is empty or already help).

**Tests:**
- `tests/help.test.mjs` (4 tests): article lint (front matter, categories, every internal link resolves); public read and search; no path traversal; host-only edit, hide and revert; ?all=1 is host-only; hand-dropped override; reports require a valid invite or peer token; inbox is host-only; resolve; rate limit 30/h. `npm test`: 45/45.
- Browser e2e `/home/claude/e2e/help-run.sh` → `help-e2e.cjs`, passing. Flow:
  - A visitor reads Help with no host tools.
  - The host searches, edits with a tip box and saves.
  - An iPhone-sized guest opens Help from the join dialog (invite hash intact), joins, opens Help mid-call, sees the host's edit, and sends a report.
  - The call is still connected afterwards.
  - The host sees the report, adds a note, resolves it, and turns it into an article draft.
  - The contextual "?" works, a `#help/` link opens directly, Revert, then Hide/Show again.
  - No browser errors.
  - Screenshots are in `out-help/shots/`.
- Fixes found by the e2e:
  - Search snippets now come from plain text: links are reduced to their words, and snippets start and end on whole words.
  - Going back to Help home sets `#help`, and a `#help/<id>` hashchange always reopens the overlay (a visit counter in its key), even when that article was open before.
  - Harness: `nocam` is a video-only scenario (an audio session never asks for the camera). `run.cjs` now applies its check only in video mode. Running it in audio previously "failed" for that reason, not because of an app bug.
- Regression on the final build: normal (audio and video), deny, nocam (video), nolink (audio and video), camdeny, osblock, inapp, iphone (audio and video), switch: **all pass**. Help e2e passes. `npm test` 45/45.
- Owner note: `help-custom/` is **not** in the ZIP and is git-ignored; copy it when upgrading (README, START-HERE and the `upgrading` article say so).

### 2026-11-06 15:40 — 0.9.0 started: in-app Help & support centre (agent: Claude)
**Owner request:** holistic documentation of every component, as a sub-section of the app, for learning the app and resolving user complaints, **updatable without shipping a new version**.
**Design:**
- Articles are Markdown files with front matter in `help/` (shipped). Host edits/new articles go in `help-custom/`, which overrides by id at runtime; the server reads files per request, so changes are live for guests through the tunnel.
- API `/api/help`: list and read are public, so guests can use them; create, edit, delete and revert are host-only.
- Problem reports go in migration `005-reports.sql`. Submitting needs a valid invite, a peer token, or the host cookie (blocks spam through the public tunnel). The host sees an inbox with resolve, and can turn a report into an article.
- Minimal safe Markdown renderer (escape first; no HTML passthrough).
- Routes `/#help`, `/#help/<id>`; contextual help links from panels.

### 2026-11-06 16:15 — 0.8.0 packaged (agent: Claude)
- Precise drift: the worklet sends `ctxEnd` (audio-clock time); the page maps it via `getOutputTimestamp()` to `tc`. `fitTiming` takes the slope from `tc` and the start from the median of arrival times `t` (avoids output-latency bias). Test: 15 s take, −100 ppm recovered within 10 ppm, where arrival times alone are worse.
- Real-browser results (Chromium, fake devices, guest via the HTTPS proxy):
  - Audio: valid `pcm_s16le` 48 kHz WAVs, each 100% own voice; the final mix was auto-built with voices balanced 48/52. Raw recording keeps the test tone at its true −21.1 dBFS, while the processed call copy has it at −35.9 dBFS (noise suppression), which proves NS is bypassed.
  - Video: final-video.mp4 is 1280×720 H.264 at a constant 30 fps plus AAC, built via the UI button.
  - **Relay case: 12 kHz content is −52 dB in the call copy and −1.1 dB in final-mix.wav** (the "thin" fix).
  - Alignment: with a single-capture guest (iPhone UA), the guest sits in final-mix 101 ms earlier than the live call heard them (call latency).
- **Harness caveat:** Chromium's fake mic restarts its file for each new capture, so with the dual-capture path (desktop UA) the raw track's content is offset by the time between captures (~6 s). Use the iPhone UA scenario for alignment measurements. Fake devices also show ±300–450 ppm "drift" with 2–3 ms checkpoint jitter (timer-driven fake clock); real hardware is unverified.
- Regression: all scenarios pass (nolink also builds the final mix). Tests 41/41.
- **Unverified on real hardware:** WAV path on real iPhone Safari (AudioWorklet + `getOutputTimestamp`), whether real devices' raw and processed captures stay sample-locked (assumed: same device stream in Chrome's audio service), true drift of real mics, ffmpeg install flow on the owner's OS, upload of ~350 MB/person/hour over a real UK uplink, and lip-sync bias (MediaRecorder start vs worklet start, estimated under 30 ms).
- Not pushed to GitHub (no authorization).

### 2026-11-06 15:30 — 0.8.0 core built; unit/server tests pass (agent: Claude)
- Chromium check: two simultaneous captures of one mic with different processing work (processed RMS 0.009 vs raw 0.088 on a steady tone). So on Chrome/Edge/Firefox the **recording uses a separate raw capture** (`recordingMic()`: NS/AGC off, AEC off only if "I wear headphones"; follows the mute button; stopped after the take). Safari/iOS (`singleCapture`) use one capture with NS/AGC off for the call too.
- `public/recorder-worklet.js` (`pcm-recorder`): 16-bit TPDF-dithered mono PCM, 1 s chunks with sample indexes, clip counting, pause/resume (solo only).
- `Recording.startPcm()`: kind `track-pcm`, mime `audio/wav;rate=N`. Each chunk is uploaded with a checkpoint `frame` (last sample index) + `t` (host-clock ms on arrival). A clip warning is shown. A WAV is built for in-app download.
- The relay AudioContext is now created at 48 kHz (except Firefox) and reused as the recording engine: it is created in the Join/Start tap for iOS.
- Uploads: `track-pcm` files are `…-voice.wav`; the header is written at seq 0 and patched on final; `<file>.timing` sidecar holds JSON lines. Call copies are renamed `backup-call-audio/video.*`.
- `server/mixer.mjs`:
  - `fitTiming`: least squares with late-outlier rejection; the ppm sanity limit is 1000.
  - Catmull-Rom resampling to a 48 kHz shared timeline, 70 Hz high-pass, gated-RMS leveling to −20 dBFS (±24 dB), expander (−42 dBFS threshold, ≤12 dB), 5 ms look-ahead limiter at −1 dBFS, dithered 16-bit mono.
  - Runs in `mix-worker.mjs`.
- `server/finals.mjs`: `/api/final` (GET status, POST `{take, what: mix|video}`) and `/api/final/file` (Range). Host-only: host cookie, and the take's room `owner_id` must match. Auto mix happens client-side when all voices are done.
  - Video: `videoArgs` (setpts by offset, trim, `fps=30:start_time=0`, scale/crop, hstack/xstack, final mix as audio, x264 veryfast crf 20).
  - `findFfmpeg` checks FFMPEG_PATH, tools/, the WinGet Links folder, Homebrew paths, then PATH.
- Live backup mix: DynamicsCompressor limiter (−3 dB, 20:1).
- UI: **Finished files** panel (mix status/progress/player/rebuild; missing-voice warning; video button, ffmpeg steps `winget install --id Gyan.FFmpeg -e` / `brew install ffmpeg`, player). Settings "I wear headphones" replaces "Reduce echo…"; a headphones checkbox in the guest join dialog; clearer download labels.
- Tests 38 + `mixer.test.mjs` (drift −200 ppm recovered to <3 ppm; clicks land within 2 samples at 5 s and 65 s; leveling 33 dB apart → <1.5 dB; limiter ceiling) + `finals.test.mjs` (WAV header/timing via the upload API, host-only final API, 0.5 s offset; **video sync test: flash on both cameras and beep all at 2.0 s ±1 frame, with one camera starting 0.75 s late**).

### 2026-11-06 14:50 — 0.8.0 started: crisp, synced recordings and a finished mix/video (agent: Claude)
**Owner report on 0.7.0:** recordings "not too good"; video makes them worse and distorted; out of sync. **Answers:**
- Files: they listened to **mix-audio / mix-video** and the in-app **My recordings downloads**. These are the call-based copies; the per-person files were not checked.
- Sound: muffled/underwater/thin, crackling/distorted, echo/other person in own file.
- Sync: lips vs voice in the video; **gets worse over time**.
- Wanted outputs: one finished mixed audio file, a finished video, and separate tracks.

**Causes, from code:**
1. The mix is built from call audio (WebRTC Opus, or the 16 kHz µ-law relay since 0.7.0), so it is thin and muffled by design.
2. Recorded tracks use `noiseSuppression` + `autoGainControl` (default on), which makes them underwater and pumping.
3. The live Web Audio mix sums inputs at gain 1 with no limiter, so it clips and crackles.
4. Video mode on the host means two MediaRecorder video encodes, a canvas composite on a 40 ms `setInterval`, and the call: CPU overload, plus the canvas/audio clocks drift and timers throttle.
5. No headphones causes speaker bleed (echo).
6. Device audio clocks drift (tens of ppm) relative to each other and to video timestamps, so tracks slide apart over an hour.

**Plan:**
- Per-person **48 kHz 16-bit PCM WAV** via AudioWorklet (`kind: track-pcm`), with per-chunk timing checkpoints (sample index vs server-clock estimate) for drift correction. The Opus track is kept as a small backup.
- Recording-track processing: NS/AGC off (AEC per headphones setting), using a separate capture if the browser supports per-track processing.
- A server-side **final-mix.wav** (worker thread, streaming): drift-corrected alignment (least-squares fit, cubic interpolation), 70 Hz high-pass, per-person leveling, gentle expander against bleed, −1 dBFS lookahead limiter.
- An ffmpeg-based **final-video.mp4** (server spawns ffmpeg if installed): per-person camera videos aligned, tiled at constant frame rate, with the final mix as audio.
- Call-based files relabelled as backup; limiter in the live mix.

### 2026-11-04 07:40 — 0.7.0 packaged (agent: Claude)
- Full regression on the final build: `deny`, `camdeny`, `osblock`, `inapp`, `nocam`, `iphone` all pass, with the relay running alongside (routes stay direct, relay muted). The extracted ZIP passes 34/34 unit tests and the `nolink` relay scenario (host mix guest 50%).
- Docs: START-HERE "HEARING EACH OTHER (NEW IN 0.7.0)" section; README "Studio audio relay" section (the README never received the 0.5.0 section, because that edit was interrupted on 31 Oct; the new section briefly notes 0.5.0/0.6.0 and points here).
- **Unverified on real hardware:** relay latency over a real Canada–UK tunnel (estimated 0.3–0.5 s mouth-to-ear, not measured); whether Chrome/Firefox echo-cancel relayed (Web Audio) playback for guests without headphones (Safari uses system voice processing; uncertain elsewhere); AudioWorklet on real iPhone Safari (supported since iOS 14.5 per spec, untested here).
- Not pushed to GitHub (no authorization).

### 2026-11-04 07:35 — 0.7.0 relay implemented and proven in browsers (agent: Claude)
- `server/relay.mjs`: dependency-free WebSocket server (RFC 6455 subset) on `upgrade` for `/api/relay`.
  - Checks: same Host/guest-origin rules as HTTP, and **Origin must equal the expected origin** (blocks cross-site WebSocket).
  - Auth: first message `{t:"auth",roomId,peerId,token}`; token hash checked; host peers also need the host cookie; peers who left (`last_seen` older than 120 s or 0) are refused (4003); 10 s auth timeout.
  - Forwarding: per-room fan-out tagged with a sender index (1 byte); `{t:"peers"}` map broadcast.
  - Limits: ≤4 KB audio frames, ≤60 frames/s, 8 per room, 64 total, drop to slow listeners above 128 KB buffered, ping every 15 s, sessions that ended get closed.
  - `server.close` is wrapped to close relay sockets.
  - CSP `connect-src` now names the exact `ws(s)://` origin per request (older Safari).
- `public/relay-worklet.js` (served at `/relay-worklet.js`, copied by Vite from `public/`):
  - `relay-capture`: 4th-order 7 kHz low-pass, resample to 16 kHz, µ-law, 640-sample (40 ms) frames.
  - `relay-player`: ring buffer, start at 100 ms, underrun gives silence then re-buffer, trims back to 100 ms if over 350 ms behind; linear-interpolation upsampling.
- `lib/relay.ts` `AudioRelay`:
  - Connects, authenticates, reconnects with backoff (stops on 4003).
  - Lazy per-peer players feed a 7.5 kHz low-pass, then a gain node (on/off per route), then speakers and a `MediaStreamDestination` (used for the host mix).
  - Skips sending when `bufferedAmount` is over 64 KB.
- Studio:
  - Route controller every 1 s per person: direct if WebRTC audio is arriving (switching back to direct needs 4 s of stable audio), else relay if relay frames are fresh, else none. It mutes the WebRTC element unless the route is direct.
  - The host mix uses the relay stream for relayed people.
  - The recording warning fires only when there is no route at all.
  - The Guest status panel shows "Connected via studio relay" / "Audio arriving (relay)"; the guest checklist shows the relay too.
  - The AudioContext is created inside the Create/Join tap (iOS autoplay rule). "Tap to turn on sound" also resumes relay audio.
  - New **Hear myself** headphones button (opt-in monitor with a headphones warning).
  - `window.__studio` exposes routes and relay stats for tests and support.
- Tests: 34/34. New `relay.test.mjs` (forwarding, refusals, origin, cookie, size, left peer, parser) and `relay-dsp.test.mjs` (level/pitch across 44.1/48 kHz, anti-alias, jitter buffer).
- Browser scenarios, with the e2e proxy now also forwarding WebSocket upgrades like cloudflared:
  - **`nolink`:** both hear each other via relay (~200 frames, ~0.1 s buffers), and the **host mix now has the guest at 50% (0.6.0: 0%)**.
  - **`normal`:** direct route, relay muted, mix 50/50 (not doubled).
  - **`switch`** (direct call killed mid-session): both sides fail over to relay in ~3 s; Hear myself toggles.
  - **`DROP`:** relay reconnects after the 8 s outage.

### 2026-11-04 07:25 — 0.7.0 started: hearing each other without a Cloudflare account (agent: Claude)
**Owner report (4 Nov):** opening the site, they can't hear themselves or the guest. Asked for a fix plus new files.
**Analysis:**
- *Can't hear yourself:* by design. The local preview is `muted` to prevent echo/feedback, and there is no self-monitoring. Add an opt-in "Hear myself (headphones)" monitor.
- *Can't hear the guest:* the live call is peer-to-peer WebRTC with STUN only. Across two home/mobile networks in different countries it often can't connect, and no TURN key has been created (owner action, needs a Cloudflare account).
**Decision:** add an **account-free audio relay through the host's own studio server**, over the same Cloudflare quick tunnel guests already reach (WebSocket at `/api/relay`; the tunnel carries HTTP/WebSocket only, so this is the only path that needs no extra service).
- Everyone always sends a low-bitrate relay stream: 16 kHz mono µ-law, 40 ms frames, ~128 kbps.
- Each listener plays the relay for a person **only while the direct WebRTC audio from that person isn't arriving**. It switches back to direct after 4 s of stable direct audio, to avoid double audio and keep the lower latency and echo cancellation of WebRTC when it works.
- The host's mixed recording uses the relay audio for relayed guests. Per-person tracks are unchanged (still recorded locally and uploaded).
**Known trade-offs to tell the owner:**
- Relay latency is higher than direct, roughly 0.3–0.5 s mouth-to-ear (estimate, not measured on a real Canada–UK link).
- Monitoring quality only; the recordings stay full quality.
- Video is not relayed (the guest's own camera file still records and uploads).
- Echo cancellation of relayed audio depends on the browser, so headphones are still strongly recommended.
- TURN remains optional for lower latency and live video.

### 2026-10-31 16:20 — 0.6.0 packaged (agent: Claude)
- Browser scenarios on the final build (Chromium, fake devices, guest via HTTPS proxy): `normal`, `deny`, `nolink`, **`camdeny`** (iPhone UA, video, camera NotAllowedError with mic allowed: joins mic-only, guest voice 100% isolated in its own file; **this was the owner's 0.5.0 failure**), **`osblock`** (Windows UA, "Permission denied by system": dialog shows Windows privacy steps, host panel lists the guest and cause), **`inapp`** (Instagram UA: explained before asking, "Open in Safari"), `nocam`, `iphone`, `DROP`. All pass. A standalone `/#check` at iPhone size with a speech-like signal (`e2e/voice.wav`) is all green, including the record test.
- Test-harness notes: headless Chromium reports a refused prompt as `NotSupportedError` (classified "unknown"); real Chrome uses `NotAllowedError`. Browser noise suppression fades steady test tones, so use `voice.wav` (syllable bursts) for level and record checks. Don't `pkill -f` patterns that appear in your own command line (it kills the shell); kill by PID.
- Docs: START-HERE has a short section on "microphone blocked when already allowed" and the check link. Version is 0.6.0 everywhere.
- Still unverified on real hardware: real iPhone Safari, real Windows/macOS privacy prompts, real tunnel, Canada–UK call. The classification for real Safari relies on the generic "not allowed" message, so iOS shows both site and system steps.
- Not pushed to GitHub (no authorization).

### 2026-10-31 16:05 — 0.6.0 implementation done, browser scenarios next (agent: Claude)
- `lib/media.ts`: `detectEnvironment` (OS, browser, in-app browser detection incl. generic iOS WKWebView / Android `wv`), `classifyMediaError` (codes: in-app, insecure, unsupported, os-blocked, dismissed, site-blocked, in-use, not-found, unknown, each with device-specific steps), `acquireMedia` (camera+mic together, then **mic alone**, then camera alone; relaxes `exact` deviceId and resolution; never re-asks after a permission refusal), `permissionState`, `diagnosticText` (no secrets).
- `src/check.tsx`: `DeviceCheck` (environment, permission state, start mic/cam, level meter, mic selector, **3-second record-and-play test** that flags a silent mic, copy details) and `ProblemCard`.
- Studio: `enableMedia` uses `acquireMedia`, so the host gets the same treatment. The join dialog shows an in-app-browser banner with copy-link, a `ProblemCard` with steps, Try again and Copy details, and an optional in-dialog mic test (stopped before Join to avoid iOS capture conflicts). There is a standalone `/#check` page, linked from the sign-in screen and Session invite.
- Migration `004-join-attempts.sql` plus action `diagnose` (requires a valid invite, rate-limited to 30 per 10 min per room, ≤2000 chars). The host poll returns attempts from the last hour, and the host sees a "Guests who couldn't start their microphone" panel.
- Tests: 26/26 (new `tests/media.test.mjs` covers detection, **the 0.5.0 camera-refused bug**, constraint relaxing, OS/site/dismissed/busy/missing classification, in-app/insecure pre-checks, report has no secrets; plus the diagnose endpoint).

### 2026-10-31 15:40 — 0.6.0 started: microphone permission failures (agent: Claude)
**Owner report on 0.5.0:** "didn't change much"; guests repeatedly told they need microphone access **when it is already allowed**.
**Root causes found in code (confirmed by reading `enableMedia`/`joinRemote`):**
1. **Bug (mine, 0.5.0):** in video sessions camera and mic are requested together. If only the camera is refused, the whole request fails with `NotAllowedError`. `joinRemote` skipped the mic-only fallback on iOS (`mediaError === "NotAllowedError" && isIOS`), so iPhone guests with a working mic were blocked.
2. Every `NotAllowedError` showed the same "Camera/microphone access is blocked" text: no camera/mic distinction, and no distinction between **site permission** and **OS permission** (Windows Privacy → Microphone → "Let desktop apps access", macOS Privacy & Security → Microphone → browser). Chrome reports the OS case as message "Permission denied by system", and a dismissed prompt as "Permission dismissed".
3. Other likely real-world causes, not visible to the app before: links opened inside **in-app browsers** (Instagram/Facebook/Messenger/LinkedIn etc.), which often have no microphone support; the **quick-tunnel address changes each restart**, so a per-site "Allow" from a previous session doesn't carry over; strict device constraints (`exact` deviceId, resolution) failing with Overconstrained/NotFound.
**Plan:** a media module that requests mic first, then camera separately, with constraint fallbacks and exact error classification; a standalone **device check** page (`/#check`) with permission state, a level meter, a 3-second record-and-playback test and a copyable diagnostic report; in-app browser detection with an "open in Safari/Chrome" fix; join-attempt diagnostics sent to the host even when a guest cannot join (validated by the invite token).

### 2026-10-31 — 0.5.0 packaged (agent: Claude)
- Fixed: the data's own mime type now wins over the requested one (seq 0) in both the recorder and the uploader, so files can't get a wrong extension if a browser reports one format and delivers another. Found by a unit test.
- The level meter resumes its AudioContext on the first tap/click/key (iPhone/Safari keep it suspended without a gesture). In headless tests the meter reads low because noise suppression fades steady test tones; real voice is unaffected.
- Phone layout for guests: single-column checklist; nav, host sign-in and mode switch hidden in a guest session.
- Tests: 19/19 unit/server tests (new: status-report privacy and size limit, Cloudflare TURN request/caching/port-53 filtering/fallback, single recorder and option fallback). Browser scenarios all pass on the final build and on the extracted ZIP: normal, deny, nocam (video), nolink, iphone (video), DROP.
- Docs: version bumped in package.json, README and START-HERE (with a pointer to this log). START-HERE does not yet describe the 0.5.0 guest checklist or TURN setup in detail.
- Not pushed to GitHub (no authorization).

### 2026-10-31 — 0.5.0 implementation milestone: all browser scenarios pass (agent: Claude)
Implemented:
- Migration `003-peer-reports.sql` (`peers.report`, `report_at`). Participants piggy-back a ≤1.5 KB JSON status on each poll (`status` query param). The host's poll returns each guest's `report` and `reportAge`.
- `iceConfiguration` supports Cloudflare TURN via `CLOUDFLARE_TURN_KEY_ID` / `CLOUDFLARE_TURN_API_TOKEN` (cached ~10 h, port 53 filtered, falls back to STUN with `relay: "unavailable"` on error).
- `RemoteRoom`: `getStats` sampling every 2 s gives a per-peer `link` (direct/relay, `receivingAudio`), plus `links()`, `reporter`, and `replaceLocal()` for mic/camera switching mid-session.
- `Recording`: `singleRecorder` (phones/Safari; the camera file carries the voice), `createRecorder()` step-down fallback, a `chunks` counter, and a 7 s no-data warning. Mime is taken from the first blob when the browser leaves it blank. The upload server accepts extra mime types.
- UI: notices render inside dialogs; Join never silently disabled (inline "enter name"/"tick box" messages, a "Waiting for microphone permission…" stage with platform-specific help); a busy or blocked camera falls back to joining with the mic only; platform-specific permission errors; a "Tap to turn on sound" banner when autoplay is blocked; a host **Guest status** panel (live call and route, audio arriving, they hear you, their mic, their track); host can record despite a failed live link (press twice within 15 s); a guest **checklist** sidebar plus tips; host-only controls hidden for guests; mic/camera switchable in-session when not recording.

Browser e2e (Chromium, fake devices, guest through the HTTPS proxy), all pass:
- `normal`: isolated tracks.
- `deny`: error shown in the dialog, button usable.
- `nocam` (video, camera throws NotReadableError): joins with mic only, guest audio file delivered.
- **`nolink`** (guest WebRTC disabled): the live call never connects and the mix has 0% guest, but **the guest's full track still arrives**. This reproduces and resolves the iPhone symptom.
- `iphone` (iPhone UA, 390×844, video): single recorder gives one `guest-…-video.webm` with only the guest voice.

Note: headless Chromium reports a denied permission as `NotSupportedError`, while real Chrome gives `NotAllowedError`. Real Safari/iOS still untested.

### 2026-10-31 — 0.5.0 work begins (agent: Claude)
**Diagnosis of the 0.4.0 field failures, from reading the code (WebKit can't be tested here):**
- *Grey Join button (laptop):* during joining, the button is disabled while the browser's camera/mic **permission prompt** is pending, and **every error is shown in a notice behind the modal's blurred backdrop**, so the guest sees nothing. Likely triggers: an unnoticed permission prompt, denied permission, or the camera already in use (for example, host and guest testing on the same laptop gives `NotReadableError`). The button also gives no hint when the name or consent box is missing.
- *iPhone guest: no audio, no file.* Several compounding causes:
  - (a) STUN-only WebRTC across countries/NATs often fails without TURN.
  - (b) The guest records **two MediaRecorders on the same mic** in video mode; iOS Safari is unreliable with that.
  - (c) `MediaRecorder` options (mime/bitrate) may be rejected by Safari, with no fallback.
  - (d) Failures appear only as a transient notice, and there is no host-side visibility into guest recorder or connection state.
  - (e) iOS needs a user tap before playing remote audio.
  - (f) The host can't start recording if a guest's live link isn't "connected", even though the guest's own track could still upload via HTTPS.
- *Guest UX:* guests see host-oriented UI with few relevant controls.

**Plan for 0.5.0:**
1. Join flow: errors inside the modal, a visible "allow camera/mic" step with permission guidance, camera-busy/denied fallback to audio-only, no silently-disabled button.
2. Guest recording robustness: one recorder on Safari/mobile, a fallback when options are rejected, and a guest status heartbeat to the host (recording, chunks sent, mic level, errors).
3. Host visibility: per-guest live link state (direct/relay/failed) and an "audio arriving" indicator from WebRTC stats, plus guest recorder and upload state. Allow recording even if a live link fails, with a warning.
4. TURN support: server-side Cloudflare TURN credential generation (`CLOUDFLARE_TURN_KEY_ID`/`CLOUDFLARE_TURN_API_TOKEN`; `POST https://rtc.live.cloudflare.com/v1/turn/keys/{id}/credentials/generate-ice-servers`, Bearer token, body `{"ttl":…}`; filter port-53 URLs). The static JSON option stays. The owner must create the account.
5. Guest-focused UI: a guided checklist, mic/camera/device controls, "Tap to hear", clear status, leave, and a mobile layout check.
