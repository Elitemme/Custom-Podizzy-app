import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, HelpCircle, CheckCircle2, Copy, Loader2, Mic, Play, RefreshCw, Video, X } from "lucide-react";
import { acquireMedia, detectEnvironment, diagnosticText, MediaAccessError, permissionState, type Problem } from "../lib/media";

type TestResult = { bytes: number; peak: number; mime: string; url: string } | null;
type CheckProps = { mode: "audio" | "video"; processing: boolean; compact?: boolean; onDiagnostics?: (text: string, problem: Problem | null) => void };

/** Shows a problem with numbered, device-specific steps. Shared by the device check and the join dialog. */
export const problemArticle = (code: Problem["code"]) => code === "in-app" || code === "insecure" || code === "unsupported" ? "trouble-cant-join" : "trouble-mic-blocked";
export function ProblemCard({ problem, onRetry, onCopy, copied, onHelp }: { problem: Problem; onRetry?: () => void; onCopy?: () => void; copied?: boolean; onHelp?: (article: string) => void }) {
  return <div className="problem-card" role="alert"><p className="problem-title"><AlertTriangle size={17} />{problem.title}</p>
    <ol className="problem-steps">{problem.steps.map((step, i) => <li key={i}>{step}</li>)}</ol>
    <div className="problem-actions">{onRetry && <button className="button lime" onClick={onRetry}><RefreshCw size={15} /> Try again</button>}{onCopy && <button className="button secondary" onClick={onCopy}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? "Copied" : "Copy details for host"}</button>}{onHelp && <button className="button secondary" onClick={() => onHelp(problemArticle(problem.code))}><HelpCircle size={15} /> Step-by-step help</button>}</div>
    <p className="problem-raw">Technical detail: {problem.raw}</p></div>;
}

export async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch { const area = document.createElement("textarea"); area.value = text; document.body.appendChild(area); area.select(); const ok = document.execCommand("copy"); area.remove(); return ok; }
}

/** A step-by-step microphone (and camera) check: what the device supports, permission, live level, and a record-and-play test. */
export default function DeviceCheck({ mode, processing, compact = false, onDiagnostics }: CheckProps) {
  const env = useRef(detectEnvironment()).current;
  const [perm, setPerm] = useState<{ microphone: string; camera: string }>({ microphone: "unknown", camera: "unknown" });
  const [stream, setStream] = useState<MediaStream | null>(null), [problem, setProblem] = useState<Problem | null>(null), [cameraProblem, setCameraProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false), [level, setLevel] = useState(0), [heard, setHeard] = useState(false), [attempts, setAttempts] = useState<string[]>([]);
  const [testing, setTesting] = useState(false), [result, setResult] = useState<TestResult>(null), [copied, setCopied] = useState(false), [devices, setDevices] = useState<MediaDeviceInfo[]>([]), [micId, setMicId] = useState("");
  const video = useRef<HTMLVideoElement>(null), analyser = useRef<AnalyserNode | null>(null), ctx = useRef<AudioContext | null>(null);

  const refreshPermissions = async () => setPerm({ microphone: await permissionState("microphone"), camera: mode === "video" ? await permissionState("camera") : "not needed" });
  useEffect(() => { void refreshPermissions(); return () => { void ctx.current?.close().catch(() => {}); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => stream?.getTracks().forEach(t => t.stop()), [stream]);
  useEffect(() => { if (video.current && stream) { video.current.srcObject = stream; void video.current.play().catch(() => {}); } }, [stream]);
  useEffect(() => { if (!result) return; return () => URL.revokeObjectURL(result.url); }, [result]);

  const report = (extra: Record<string, unknown> = {}) => diagnosticText(env, {
    "Microphone permission": perm.microphone, ...(mode === "video" ? { "Camera permission": perm.camera } : {}),
    "Microphone": stream?.getAudioTracks()[0] ? `${stream.getAudioTracks()[0].label || "on"} (${stream.getAudioTracks()[0].readyState})` : "not started",
    ...(mode === "video" ? { "Camera": stream?.getVideoTracks()[0] ? stream.getVideoTracks()[0].label || "on" : cameraProblem ? `failed: ${cameraProblem.raw}` : "not started" } : {}),
    "Heard sound": heard ? "yes" : "no", ...(result ? { "Record test": `${result.bytes} bytes, peak ${result.peak.toFixed(2)}, ${result.mime || "unknown format"}` } : {}),
    ...(problem ? { "Problem": `${problem.code} — ${problem.raw}` } : {}), "Attempts": attempts.join(" | ") || "none", ...extra });

  async function start(deviceId = micId) {
    setBusy(true); setProblem(null); setCameraProblem(null); setResult(null);
    stream?.getTracks().forEach(t => t.stop());
    try {
      // AudioContext must be created inside the tap on iPhone/Safari.
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AC && !ctx.current) ctx.current = new AC(); void ctx.current?.resume().catch(() => {});
      const got = await acquireMedia({ mode, processing, resolution: 720, micId: deviceId || undefined }, env);
      setAttempts(got.attempts); setCameraProblem(got.cameraProblem); setStream(got.stream);
      if (ctx.current) { const node = ctx.current.createAnalyser(); node.fftSize = 512; ctx.current.createMediaStreamSource(got.stream).connect(node); analyser.current = node; }
      setDevices(await navigator.mediaDevices.enumerateDevices().catch(() => []));
      setMicId(got.stream.getAudioTracks()[0]?.getSettings().deviceId || "");
      onDiagnostics?.(report({ Result: got.cameraProblem ? "microphone OK, camera failed" : "OK" }), got.cameraProblem);
    } catch (error) {
      const p = error instanceof MediaAccessError ? error.problem : { code: "unknown" as const, kind: "microphone" as const, title: "The microphone couldn’t start.", steps: ["Reload and try again."], raw: String(error) };
      setProblem(p); onDiagnostics?.(report({ Problem: `${p.code} — ${p.raw}` }), p);
    } finally { setBusy(false); void refreshPermissions(); }
  }

  useEffect(() => {
    if (!stream) { setLevel(0); return; }
    const values = new Uint8Array(512);
    const timer = setInterval(() => { const node = analyser.current; if (!node) return; node.getByteTimeDomainData(values); let peak = 0; for (const v of values) peak = Math.max(peak, Math.abs(v - 128) / 128); setLevel(peak); if (peak > 0.08) setHeard(true); }, 80);
    return () => clearInterval(timer);
  }, [stream]);

  async function recordTest() {
    if (!stream) return; setTesting(true); setResult(null);
    try {
      const audio = new MediaStream(stream.getAudioTracks()), chunks: Blob[] = []; let peak = 0;
      const recorder = env.recorderAudio ? new MediaRecorder(audio, { mimeType: env.recorderAudio }) : new MediaRecorder(audio);
      const values = new Uint8Array(512), sampler = setInterval(() => { analyser.current?.getByteTimeDomainData(values); for (const v of values) peak = Math.max(peak, Math.abs(v - 128) / 128); }, 50);
      await new Promise<void>((resolve, reject) => { recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); }; recorder.onstop = () => resolve(); recorder.onerror = () => reject(new Error("recorder error")); recorder.start(500); setTimeout(() => recorder.state !== "inactive" && recorder.stop(), 3000); });
      clearInterval(sampler);
      const blob = new Blob(chunks, { type: chunks[0]?.type || recorder.mimeType || "audio/webm" });
      setResult({ bytes: blob.size, peak, mime: blob.type, url: URL.createObjectURL(blob) });
    } catch (error) { setResult({ bytes: 0, peak: 0, mime: `failed: ${error instanceof Error ? error.message : "unknown"}`, url: "" }); }
    finally { setTesting(false); }
  }

  const row = (ok: boolean | null, label: string, detail: string) => <li className={ok === null ? "" : ok ? "ok" : "bad"}><span>{ok === null ? "·" : ok ? <Check size={12} /> : <X size={12} />}</span><div><strong>{label}</strong><small>{detail}</small></div></li>;
  const mic = stream?.getAudioTracks()[0];
  return <div className={`device-check ${compact ? "compact" : ""}`}>
    <ul className="check-list">
      {row(!env.inApp, "Opened in a real browser", env.inApp ? `Inside ${env.inApp}. Open the link in ${env.os === "iOS" ? "Safari" : "Chrome"} instead.` : `${env.os} · ${env.browser}`)}
      {row(env.secure && env.mediaDevices, "Browser can use a microphone", env.secure ? env.mediaDevices ? "Yes" : "No camera/microphone support here" : "Page is not secure (https)")}
      {row(perm.microphone === "granted" ? true : perm.microphone === "denied" ? false : null, "Microphone permission", perm.microphone === "granted" ? "Allowed for this site" : perm.microphone === "denied" ? "Blocked for this site" : perm.microphone === "prompt" ? "You’ll be asked when you press the button" : "Your browser will ask when you press the button")}
      {row(mic ? mic.readyState === "live" : problem ? false : null, "Microphone started", mic ? mic.label || "Working" : problem ? "Not started; see below" : "Press “Check my microphone”")}
      {row(stream ? heard : null, "Sound detected", !stream ? "—" : heard ? "We can hear you" : "Say something. If the bars don’t move, pick another microphone below")}
      {mode === "video" && row(stream ? !!stream.getVideoTracks().length : cameraProblem ? false : null, "Camera", stream?.getVideoTracks().length ? "Working" : cameraProblem ? "Not working; you can still join with your voice" : "—")}
      {row(result ? result.bytes > 0 && result.peak > 0.05 : env.mediaRecorder ? null : false, "Recording works", !env.mediaRecorder ? "This browser can’t record" : !result ? "Use “Record 3-second test” below" : result.bytes === 0 ? `Recording failed (${result.mime})` : result.peak > 0.05 ? "Recorded and heard your voice" : "Recorded, but it was silent. Check the microphone choice")}
    </ul>
    {!stream && <button className="button lime full-width" disabled={busy} onClick={() => void start()}>{busy ? <Loader2 size={16} className="spin" /> : <Mic size={16} />}{busy ? "Waiting for permission…" : problem ? "Try again" : `Check my microphone${mode === "video" ? " & camera" : ""}`}</button>}
    {busy && <p className="permission-hint">If a pop-up appears, choose “Allow”. {env.os === "iOS" || env.os === "Android" ? "" : "On a computer it appears near the address bar at the top-left."}</p>}
    {problem && <ProblemCard problem={problem} onRetry={() => void start()} onCopy={async () => setCopied(await copyText(report()))} copied={copied} />}
    {stream && <>
      <div className="check-meter" aria-label={`Microphone level ${Math.round(level * 100)}%`}>{Array.from({ length: 24 }, (_, i) => <span key={i} className={i / 24 < level * 1.6 ? i > 19 ? "hot" : "lit" : ""} />)}</div>
      {devices.filter(d => d.kind === "audioinput").length > 1 && <><label className="field-label" htmlFor="check-mic">MICROPHONE</label><select id="check-mic" value={micId} onChange={e => { setMicId(e.target.value); setHeard(false); void start(e.target.value); }}>{devices.filter(d => d.kind === "audioinput").map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}</select></>}
      {mode === "video" && stream.getVideoTracks().length > 0 && <video ref={video} className="check-video self-video" muted playsInline autoPlay />}
      {cameraProblem && <details className="camera-problem"><summary>Camera not working (optional): how to fix</summary><ProblemCard problem={cameraProblem} /></details>}
      <div className="problem-actions"><button className="button secondary" disabled={testing} onClick={() => void recordTest()}>{testing ? <Loader2 size={15} className="spin" /> : <Mic size={15} />}{testing ? "Recording… speak now" : "Record 3-second test"}</button><button className="button secondary" onClick={async () => setCopied(await copyText(report()))}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? "Copied" : "Copy details"}</button></div>
      {result?.url && <div className="check-playback"><Play size={15} /><audio controls src={result.url} /></div>}
      {heard && (!result || result.peak > 0.05) && <p className="check-ok"><CheckCircle2 size={16} /> Your microphone works{mode === "video" && stream.getVideoTracks().length ? " and so does your camera" : ""}.</p>}
    </>}
    {!compact && mode === "audio" && <p className="muted-copy"><Video size={12} /> Video sessions also check the camera; the camera is optional.</p>}
  </div>;
}
