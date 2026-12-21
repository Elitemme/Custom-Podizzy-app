// Optional: turns a remote-session folder into editor-friendly files, lined up to start together.
// Needs ffmpeg installed (https://ffmpeg.org/download.html). Usage:
//   node scripts/prepare-for-editing.mjs [path-to-session-folder]
// Without a path, the newest folder in ./recordings (or RECORDINGS_DIR) is used.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const fail = message => { console.error(message); process.exit(1); };
if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0)
  fail("ffmpeg is not installed. Install it from https://ffmpeg.org/download.html (Mac with Homebrew: brew install ffmpeg; Windows: winget install ffmpeg), then reopen this window.");

let folder = process.argv[2] ? resolve(process.argv[2]) : null;
if (!folder) {
  const root = resolve(appRoot, process.env.RECORDINGS_DIR || "recordings");
  const sessions = existsSync(root) ? readdirSync(root).map(n => join(root, n)).filter(p => existsSync(join(p, "session.json"))) : [];
  if (!sessions.length) fail(`No remote-session recordings found in ${root}.`);
  folder = sessions.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}
const manifest = JSON.parse(readFileSync(join(folder, "session.json"), "utf8"));
const out = join(folder, "for-editing"); mkdirSync(out, { recursive: true });
console.log(`Preparing "${manifest.title}" from ${folder}\n`);
let problems = 0;
for (const track of manifest.tracks) {
  if (!track.complete) { console.log(`! ${track.file}: did not finish arriving; converting what was received.`); problems++; }
  const offset = Math.max(0, track.offsetSeconds || 0), source = join(folder, track.file), stem = basename(track.file).replace(/\.[^.]+$/, "");
  const isVideo = track.kind.endsWith("video");
  // Pad the start with silence/black by the track's offset so every file starts at the same moment.
  const args = isVideo
    ? ["-i", source, "-vf", `fps=30,tpad=start_duration=${offset}:color=black`, "-af", `adelay=${Math.round(offset * 1000)}:all=1,aresample=48000`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", join(out, `${stem}.mp4`)]
    : ["-i", source, "-vn", "-af", `adelay=${Math.round(offset * 1000)}:all=1,aresample=48000`, "-c:a", "pcm_s24le", join(out, `${stem}.wav`)];
  const result = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: ["ignore", "inherit", "inherit"] });
  if (result.status !== 0) { console.log(`x ${track.file}: conversion failed.`); problems++; }
  else console.log(`✓ ${track.name} · ${track.kind}${offset ? ` · shifted ${offset.toFixed(2)} s` : ""} → for-editing/${stem}.${isVideo ? "mp4" : "wav"}`);
}
console.log(`\nDone. Import everything in ${out} into your editor at the same start point.`);
console.log("Offsets are estimated from the network clock; check alignment by ear (a clap at the start helps).");
if (problems) process.exitCode = 1;
