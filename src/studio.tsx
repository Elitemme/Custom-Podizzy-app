
import { useCallback, useEffect, useRef, useState } from "react";
import Access, { hostSignIn } from "./access";
import { AudioLines, ArrowUpRight, BookOpen, Check, CheckCircle2, ChevronRight, Circle, Copy, Download, FileAudio, Film, Flag, Folder, Headphones, HelpCircle, Link2, Loader2, Mic, MicOff, MoreHorizontal, Pause, Play, Plus, Radio, Settings2, ShieldCheck, Square, Trash2, Users, Video, VideoOff, Volume2, X } from "lucide-react";
import { Recording, deleteTake, downloadBlob, extension, listTakes, safeName, takeBlob, trackLabel, type RecordSource, type Take } from "../lib/recordings";
import { RemoteRoom, studioApi, type Delivery, type JoinAttempt, type Person, type Session } from "../lib/remote";
import { TrackUploader, type UploadState } from "../lib/uploader";
import { acquireMedia, detectEnvironment, diagnosticText, MediaAccessError, type Problem } from "../lib/media";
import DeviceCheck, { ProblemCard, copyText } from "./check";
import HelpCenter from "./help";
import { AudioRelay } from "../lib/relay";
type AudioRoute = "direct" | "relay" | "none";

type Prefs = { brand: string; creator: string; name: string; resolution: number; echo: boolean; headphones: boolean };
const defaults: Prefs = { brand: "Custom Podcast", creator: "James Jazz", name: "James Jazz", resolution: 720, echo: true, headphones: false };
const clock = (seconds: number) => { const n = Math.floor(seconds); return `${Math.floor(n / 3600).toString().padStart(2, "0")}:${Math.floor(n / 60 % 60).toString().padStart(2, "0")}:${(n % 60).toString().padStart(2, "0")}`; };
const size = (bytes: number) => bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
const previewKind = (take: Take) => (take.tracks.find(t => t.kind === take.mode) || take.tracks.find(t => t.kind === (take.mode === "video" ? "track-video" : "track")) || take.tracks[0])?.kind || take.mode;
const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/i.test(ua) || (typeof navigator !== "undefined" && navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isSafari = /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(ua);
const isPhone = isIOS || /Android/i.test(ua);
/** iPhone/iPad, Android and Safari get one recorder per person (camera file includes the voice). */
const singleRecorder = isPhone || isSafari;
const platformName = () => `${isIOS ? (/iPad/i.test(ua) || navigator.maxTouchPoints > 1 && !/iPhone/i.test(ua) ? "iPad" : "iPhone") : /Android/i.test(ua) ? "Android" : /Windows/i.test(ua) ? "Windows" : /Mac/i.test(ua) ? "Mac" : "Computer"} · ${/Edg\//.test(ua) ? "Edge" : /CriOS|Chrome/.test(ua) ? "Chrome" : /FxiOS|Firefox/.test(ua) ? "Firefox" : isSafari ? "Safari" : "Browser"}`;
const permissionHelp = () => isIOS ? "On iPhone/iPad: tap “aA” in Safari’s address bar → Website Settings → set Microphone (and Camera) to Allow, then tap Join again." : /Android/i.test(ua) ? "On Android: tap the icon left of the address bar → Permissions → allow Microphone (and Camera), then tap Join again." : "Click the camera or lock icon at the left of the address bar, set Microphone (and Camera) to Allow, then click Join again.";
const deliveryLabel = (kind: string) => ({ "track-pcm": "voice (WAV)", "track": "voice (compressed copy)", "track-video": "camera", "mix-audio": "call backup audio", "mix-video": "call backup video" } as Record<string, string>)[kind] || kind;
/** Safari/iPhone apply one set of voice processing per microphone, so they record with noise suppression and auto-gain off. */
const singleCapture = isSafari || isIOS;
const timeText = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
type FinalJob = { state: "idle" | "running" | "done" | "error"; progress?: number; error?: string; result?: { duration?: number; built?: number; tracks?: { name: string; offsetMs: number; driftPpm: number; gainDb: number }[] } };
type FinalStatus = { folder: string; mix: FinalJob; video: FinalJob; ffmpeg: boolean; voices: { name: string; done: boolean }[]; cameras: { name: string; done: boolean }[]; stale: boolean };
function StreamVideo({ stream, muted = false, register, onBlocked }: { stream: MediaStream; muted?: boolean; register?: (el: HTMLVideoElement | null) => void; onBlocked?: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const registerRef = useRef(register); registerRef.current = register;
  const blockedRef = useRef(onBlocked); blockedRef.current = onBlocked;
  useEffect(() => { const el = ref.current; if (!el) return; el.srcObject = stream; registerRef.current?.(el); void el.play().catch(() => blockedRef.current?.()); return () => { registerRef.current?.(null); el.srcObject = null; }; }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={muted ? "self-video" : ""} />;
}
function Waveform({ level, active }: { level: number; active: boolean }) {
  return <div className={`waveform ${active ? "active" : ""}`} aria-hidden="true">{Array.from({ length: 43 }, (_, i) => <span key={i} style={{ height: `${active ? 6 + level * (24 + 74 * Math.abs(Math.sin(i * 1.7))) : 5 + 17 * Math.abs(Math.sin(i * .7))}px`, transitionDelay: `${i % 3 * 18}ms` }} />)}</div>;
}
function Modal({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close); closeRef.current = close;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const panel = ref.current; panel?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
      if (e.key === "Tab" && panel) {
        const nodes = Array.from(panel.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], video[controls], audio[controls]'));
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && (document.activeElement === last || document.activeElement === panel)) { e.preventDefault(); first?.focus(); }
      }
    }; document.addEventListener("keydown", handler); return () => { document.removeEventListener("keydown", handler); previous?.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}><div className="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}><div className="modal-heading"><h2>{title}</h2><button className="icon-button" onClick={close} aria-label="Close dialog"><X size={19} /></button></div>{children}</div></div>;
}

export default function Studio() {
  const [prefs, setPrefs] = useState<Prefs>(defaults), [loaded, setLoaded] = useState(false);
  const [access, setAccess] = useState<"loading" | "host" | "guest" | "signed-out">("loading");
  const [page, setPage] = useState<"studio" | "recordings" | "settings">("studio");
  const [mode, setMode] = useState<"video" | "audio">("video"), [title, setTitle] = useState("My first episode");
  const [stream, setStream] = useState<MediaStream | null>(null), [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState(""), [cameraId, setCameraId] = useState(""), [micOn, setMicOn] = useState(true), [camOn, setCamOn] = useState(true);
  const [level, setLevel] = useState(0), [busy, setBusy] = useState(false), [status, setStatus] = useState<"idle" | "recording" | "paused" | "saving">("idle");
  const [seconds, setSeconds] = useState(0), [takes, setTakes] = useState<Take[]>([]), [markers, setMarkers] = useState(0);
  const [session, setSession] = useState<Session | null>(null), [people, setPeople] = useState<Person[]>([]), [hostRecording, setHostRecording] = useState(false);
  const [modal, setModal] = useState<"invite" | "join" | "help" | null>(null), [invitation, setInvitation] = useState<{ roomId: string; invite: string } | null>(null), [joinLink, setJoinLink] = useState("");
  const [consent, setConsent] = useState(false), [copied, setCopied] = useState(false);
  // Help & support centre: null = closed, "" = home, otherwise an article id ("report" / "reports" open those screens).
  const [helpOpen, setHelpOpen] = useState<string | null>(() => { if (typeof location === "undefined") return null; const m = /^#help(?:\/([a-z0-9-]+))?$/.exec(location.hash); return m ? m[1] ?? "" : null; });
  const [openReports, setOpenReports] = useState(0), [helpVisit, setHelpVisit] = useState(0);
  useEffect(() => { // host: count open problem reports for the badge on Help & support
    if (access !== "host" || helpOpen !== null) return;
    const check = () => fetch("/api/help/reports", { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(d => { if (d) setOpenReports(d.reports.filter((r: { status: string }) => r.status === "open").length); }).catch(() => {});
    void check(); const timer = setInterval(check, 60000); return () => clearInterval(timer);
  }, [access, helpOpen]);
  useEffect(() => { const onHash = () => { const m = /^#help(?:\/([a-z0-9-]+))?$/.exec(location.hash); if (m) { setHelpOpen(m[1] ?? ""); setHelpVisit(v => v + 1); } }; addEventListener("hashchange", onHash); return () => removeEventListener("hashchange", onHash); }, []);
  const [notice, setNotice] = useState<{ message: string; kind: "success" | "error" | "info" } | null>(null);
  const [playback, setPlayback] = useState<{ take: Take; kind: string; url: string } | null>(null), [confirmDelete, setConfirmDelete] = useState<Take | null>(null);
  const [directory, setDirectory] = useState<FileSystemDirectoryHandle | null>(null);
  const [guestOrigin, setGuestOrigin] = useState<string | null>(null), [guestOnly, setGuestOnly] = useState(false), [relayConfigured, setRelayConfigured] = useState(false);
  const picker = (window as Window & { showDirectoryPicker?: (options: { mode: string }) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  const invitationOrigin = guestOrigin || location.origin;
  const [storage, setStorage] = useState<number | null>(null);
  const [hostTake, setHostTake] = useState<string | null>(null), [deliveries, setDeliveries] = useState<Delivery[]>([]), [upload, setUpload] = useState<UploadState | null>(null), [recordingsDir, setRecordingsDir] = useState<string | null>(null);
  const uploader = useRef<TrackUploader | null>(null), guestTakeStarted = useRef<string | null>(null), uploadRef = useRef<UploadState | null>(null);
  uploadRef.current = upload;
  const uploading = !!upload && !upload.finished && !upload.error;
  const [joinStage, setJoinStage] = useState<"permission" | "connecting" | null>(null), [audioBlocked, setAudioBlocked] = useState(false), [cameraFallback, setCameraFallback] = useState(false), [showGuestHelp, setShowGuestHelp] = useState(false);
  const levelRef = useRef(0), micOnRef = useRef(true), confirmStart = useRef(0);
  const [attempts, setAttempts] = useState<JoinAttempt[]>([]);
  // Live-audio route per remote person: direct browser-to-browser call, or the studio relay through this server.
  const relayRef = useRef<AudioRelay | null>(null), relayCtx = useRef<AudioContext | null>(null), modesRef = useRef(new Map<string, AudioRoute>()), directSince = useRef(new Map<string, number>());
  const [modes, setModes] = useState<Record<string, AudioRoute>>({});
  const recMic = useRef<{ stream: MediaStream; separate: boolean } | null>(null);
  const [lastTake, setLastTake] = useState<string | null>(null), [finals, setFinals] = useState<FinalStatus | null>(null), autoMixed = useRef(new Set<string>());
  const [monitorOn, setMonitorOn] = useState(false), monitorRef = useRef<{ ctx: AudioContext; source: MediaStreamAudioSourceNode } | null>(null);
  const [mediaProblem, setMediaProblem] = useState<Problem | null>(null), [showCheck, setShowCheck] = useState(false), [problemCopied, setProblemCopied] = useState(false);
  const deviceEnv = useRef(detectEnvironment()).current;
  const [checkPage] = useState(() => typeof location !== "undefined" && /^#check\b/.test(location.hash)), [checkMode, setCheckMode] = useState<"audio" | "video">("audio");
  const streamRef = useRef<MediaStream | null>(null), recorder = useRef<Recording | null>(null), remote = useRef<RemoteRoom | null>(null);
  const peopleRef = useRef<Person[]>([]), localVideo = useRef<HTMLVideoElement | null>(null), remoteVideos = useRef(new Map<string, HTMLVideoElement>());
  const prefsRef = useRef(prefs), statusRef = useRef(status), sessionRef = useRef(session), mounted = useRef(true);
  prefsRef.current = prefs; statusRef.current = status; sessionRef.current = session; levelRef.current = level; micOnRef.current = micOn;
  const report = useCallback((message: string, kind: "success" | "error" | "info" = "error") => setNotice({ message, kind }), []);
  const refreshTakes = useCallback(async () => { const data = await listTakes(); if (mounted.current) setTakes(data); }, []);
  const hearGuests = () => { setAudioBlocked(false); void relayCtx.current?.resume().catch(() => setAudioBlocked(true)); for (const [id, video] of remoteVideos.current) { const route = modesRef.current.get(id); video.muted = route !== undefined && route !== "direct"; void video.play().catch(() => { setAudioBlocked(true); report("Your browser is still blocking sound. Tap “Turn on sound” again, and check the device isn’t on silent."); }); } };
  const registerLocal = useCallback((el: HTMLVideoElement | null) => { localVideo.current = el; }, []);
  const sources = useCallback((): RecordSource[] => {
    const current = streamRef.current; if (!current) return [];
    const own = { id: "local", name: prefsRef.current.name || "You", stream: current, video: localVideo.current };
    // Guests save their own clean track; the host records the complete conversation.
    if (sessionRef.current?.role === "guest") return [own];
    return [own, ...peopleRef.current.flatMap(p => {
      const relayed = modesRef.current.get(p.id) === "relay" ? relayRef.current?.streamFor(p.id) : null;
      if (relayed) return [{ id: p.id, name: p.name, stream: relayed, video: remoteVideos.current.get(p.id) }];
      return p.stream && p.state === "connected" ? [{ id: p.id, name: p.name, stream: p.stream, video: remoteVideos.current.get(p.id) }] : [];
    })];
  }, []);
  useEffect(() => {
    mounted.current = true;
    try { const saved = localStorage.getItem("custom-podcast-preferences"); if (saved) { const parsed = JSON.parse(saved); setPrefs({ ...defaults, ...parsed }); } } catch { /* Defaults remain usable. */ }
    setLoaded(true); void refreshTakes();
    void navigator.storage?.estimate?.().then(s => { if (s.quota) setStorage(Math.max(0, s.quota - (s.usage || 0))); }).catch(() => {});
    const args = new URLSearchParams(window.location.hash.slice(1));
    if (args.get("room") && args.get("invite")) { setInvitation({ roomId: args.get("room")!, invite: args.get("invite")! }); setModal("join"); setAccess("guest"); setPrefs(p => ({ ...p, name: "" })); }
    void (async () => {
      try {
        const response = await fetch("/api/auth/me"); if (!response.ok) throw new Error("The studio server is unavailable.");
        const data = await response.json() as { authenticated: boolean; brand: string; creator: string; guestOrigin?: string; hostOnlyLocal?: boolean; relayConfigured?: boolean; recordingsDir?: string };
        setGuestOrigin(data.guestOrigin || null); setRecordingsDir(data.recordingsDir || null); setGuestOnly(!!data.hostOnlyLocal); setRelayConfigured(!!data.relayConfigured);
        setPrefs(p => ({ ...p, brand: localStorage.getItem("custom-podcast-preferences") && !args.has("room") ? p.brand : data.brand, creator: localStorage.getItem("custom-podcast-preferences") && !args.has("room") ? p.creator : data.creator }));
        if (data.authenticated) setAccess(args.has("room") ? "guest" : "host");
        else if (args.get("hostkey")) { await hostSignIn(args.get("hostkey")!); history.replaceState(null, "", location.pathname); setAccess("host"); }
        else if (!args.has("room")) setAccess("signed-out");
      } catch (error) { if (!args.has("room")) setAccess("signed-out"); report(error instanceof Error ? error.message : "Unable to reach the studio."); }
    })();
    const before = (event: BeforeUnloadEvent) => { const sending = uploadRef.current && !uploadRef.current.finished && !uploadRef.current.error;
      if (statusRef.current !== "idle" || sessionRef.current || sending) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", before);
    return () => { mounted.current = false; window.removeEventListener("beforeunload", before); remote.current?.close(); streamRef.current?.getTracks().forEach(t => t.stop()); };
  }, [refreshTakes, report]);
  useEffect(() => { if (access !== "host") return; void fetch("/api/auth/me").then(r => r.json()).then((d: { recordingsDir?: string }) => setRecordingsDir(d.recordingsDir || null)).catch(() => {}); }, [access]);
  useEffect(() => { if (loaded) try { localStorage.setItem("custom-podcast-preferences", JSON.stringify(prefs)); } catch {} }, [prefs, loaded]);
  useEffect(() => {
    if (!invitation) return;
    void studioApi({ action: "inspect", ...invitation }).then(data => { setTitle(data.title); setMode(data.mode); }).catch(error => report(error.message));
  }, [invitation, report]);
  useEffect(() => {
    if (!stream) { setLevel(0); return; }
    const Audio = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Audio) return;
    const context = new Audio(), analyser = context.createAnalyser(); analyser.fftSize = 256;
    const input = context.createMediaStreamSource(stream); input.connect(analyser); void context.resume().catch(() => {});
    // iPhone/Safari keep audio processing suspended until a tap; resume the meter on the next interaction.
    const unlock = () => { if (context.state !== "running") void context.resume().catch(() => {}); };
    document.addEventListener("pointerdown", unlock); document.addEventListener("touchend", unlock); document.addEventListener("keydown", unlock);
    const values = new Uint8Array(analyser.fftSize), timer = setInterval(() => { analyser.getByteTimeDomainData(values); const energy = Math.sqrt(values.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / values.length); setLevel(Math.min(1, energy * 4)); }, 100);
    return () => { clearInterval(timer); document.removeEventListener("pointerdown", unlock); document.removeEventListener("touchend", unlock); document.removeEventListener("keydown", unlock); input.disconnect(); void context.close(); };
  }, [stream]);
  useEffect(() => { if (status === "idle") return; const timer = setInterval(() => { if (recorder.current) setSeconds(recorder.current.elapsed()); }, 250); return () => clearInterval(timer); }, [status]);
  useEffect(() => {
    if (status !== "recording") return;
    let lock: WakeLockSentinel | null = null, cancelled = false;
    const acquire = async () => { try { if (navigator.wakeLock && document.visibilityState === "visible") { const next = await navigator.wakeLock.request("screen"); if (cancelled) await next.release(); else lock = next; } } catch {} };
    const visibility = () => { if (document.hidden) report("Keep the studio visible and your screen unlocked. Your browser may pause recording in the background.", "info"); else void acquire(); };
    void acquire(); document.addEventListener("visibilitychange", visibility);
    return () => { cancelled = true; document.removeEventListener("visibilitychange", visibility); void lock?.release(); };
  }, [status, report]);
  useEffect(() => { if (!playback) return; return () => URL.revokeObjectURL(playback.url); }, [playback]);

  async function enableMedia(nextMode = mode, nextMic = micId, nextCamera = cameraId) {
    let next: MediaStream;
    try {
      const got = await acquireMedia({ mode: nextMode, micId: nextMic || undefined, cameraId: nextCamera || undefined, processing: singleCapture ? { echo: !prefs.headphones, noise: false, gain: false } : true, resolution: prefs.resolution }, deviceEnv);
      next = got.stream; setMediaProblem(null);
      if (got.cameraProblem) { setCameraFallback(true); report(`Your camera couldn’t start, so you’re on microphone only. ${got.cameraProblem.title}`, "info"); } else setCameraFallback(false);
    } catch (error) { if (error instanceof MediaAccessError) setMediaProblem(error.problem); throw error; }
    streamRef.current?.getTracks().forEach(track => track.stop()); streamRef.current = next;
    next.getAudioTracks().forEach(t => { t.enabled = micOn; t.onended = () => report("Your microphone disconnected. Stop recording and reconnect it."); });
    next.getVideoTracks().forEach(t => { t.enabled = camOn; }); setStream(next);
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => []); setDevices(all);
    setMicId(next.getAudioTracks()[0]?.getSettings().deviceId || nextMic); setCameraId(next.getVideoTracks()[0]?.getSettings().deviceId || nextCamera);
    return next;
  }
  async function run(work: () => Promise<void>) { if (busy) return; setBusy(true); try { await work(); } catch (error) { report(error instanceof Error ? error.message : "Something went wrong. Please try again."); } finally { setBusy(false); } }
  async function changeMode(next: "video" | "audio") { if (status !== "idle" || session) return; if (stream) await run(async () => { await enableMedia(next); setMode(next); }); else setMode(next); }
  async function connect(next: Session, media: MediaStream) {
    const room = new RemoteRoom(next, media, (people, recording, info) => { peopleRef.current = people; setPeople(people); setHostRecording(recording); setHostTake(info.take); setDeliveries(info.uploads); setAttempts(info.attempts); }, message => report(message), () => { setSession(null); remote.current = null; setHostRecording(false); stopRelay(); });
    room.reporter = () => {
      const up = uploadRef.current, track = streamRef.current?.getAudioTracks()[0];
      return { v: 1, recording: statusRef.current === "recording", take: recorder.current?.take.id ?? null, chunks: recorder.current?.chunks ?? 0, pendingBytes: up?.pendingBytes ?? 0, sentBytes: up?.sentBytes ?? 0, delivered: !!up?.finished, error: up?.error ? up.error.slice(0, 160) : null,
        mic: !track ? "none" : track.readyState === "ended" ? "ended" : !micOnRef.current ? "muted" : track.muted ? "interrupted" : "live", level: Math.round(levelRef.current * 100) / 100, platform: platformName(), links: Object.fromEntries(Object.entries(room.links()).map(([id, l]) => { const relayed = modesRef.current.get(id) === "relay"; return [id, { ...l, hearing: l.hearing || relayed, route: relayed ? "studio relay" : l.route }]; })) };
    };
    try { await room.start(); remote.current = room; setSession(next); } catch (error) { room.close(); await studioApi({ action: "leave" }, next).catch(() => {}); throw error; }
    void startRelay(next, media);
  }
  /** Must run inside a tap/click so iPhone/Safari allow the relay's sound to play. */
  function ensureRelayContext() {
    if (!relayCtx.current || relayCtx.current.state === "closed") { const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext; if (AC) { try { relayCtx.current = deviceEnv.browser === "Firefox" ? new AC() : new AC({ sampleRate: 48000 }); } catch { relayCtx.current = new AC(); } } }
    void relayCtx.current?.resume().catch(() => {}); return relayCtx.current;
  }
  async function startRelay(next: Session, media: MediaStream) {
    const ctx = relayCtx.current ?? ensureRelayContext(); if (!ctx || typeof AudioWorkletNode === "undefined") return;
    relayRef.current?.close();
    const relay = new AudioRelay(ctx, { roomId: next.roomId, peerId: next.peerId, token: next.token });
    relayRef.current = relay;
    try { await relay.start(media); } catch { if (relayRef.current === relay) relayRef.current = null; report("The backup audio route couldn’t start in this browser; the direct call will still be tried.", "info"); }
  }
  function stopRelay() { relayRef.current?.close(); relayRef.current = null; modesRef.current.clear(); directSince.current.clear(); setModes({}); }
  async function createRemote() { await run(async () => { ensureRelayContext(); const media = streamRef.current || await enableMedia(); const next = await studioApi<Session>({ action: "create", title, mode, name: prefs.name }); await connect(next, media); report("Your remote session is ready. Copy the link for a guest. They do not need an account to join.", "success"); }); }
  async function joinRemote() {
    await run(async () => {
      ensureRelayContext();
      let link = invitation;
      if (!link) { let parsed: URL; try { parsed = new URL(joinLink.trim()); } catch { throw new Error("Paste the complete session invitation link."); } if (parsed.origin !== location.origin) throw new Error("Use an invitation from this studio."); const p = new URLSearchParams(parsed.hash.slice(1)); link = { roomId: p.get("room") || "", invite: p.get("invite") || "" }; }
      setShowCheck(false); setMediaProblem(null);
      if (!prefs.name.trim()) throw new Error("Enter your name first, so the host knows who you are.");
      if (!consent) throw new Error("Tick the box to agree to the recording notice, then press Join.");
      setNotice(null);
      const info = await studioApi({ action: "inspect", ...link }); setMode(info.mode); setTitle(info.title);
      setJoinStage("permission");
      let media: MediaStream;
      try { media = streamRef.current && mode === info.mode ? streamRef.current : await enableMedia(info.mode); }
      catch (error) {
        // Tell the host why this guest can't join, so they can help (validated by the invitation; no secrets included).
        const problem = error instanceof MediaAccessError ? error.problem : null;
        void studioApi({ action: "diagnose", ...link, name: prefs.name, report: diagnosticText(deviceEnv, { Problem: problem ? `${problem.code} — ${problem.raw}` : String(error), Summary: problem?.title ?? "" }).slice(0, 1800) }).catch(() => {});
        if (problem) { setNotice(null); return; }
        throw error;
      }
      setJoinStage("connecting");
      const next = await studioApi<Session>({ action: "join", ...link, name: prefs.name, consent }); await connect(next, media);
      history.replaceState(null, "", location.pathname); setModal(null); setInvitation(null); report(!media.getVideoTracks().length && info.mode === "video" ? "You’re in, with microphone only (your camera couldn’t start). Your voice will still be recorded and sent to the host." :"You’re in the studio. When the host presses record, your own microphone is recorded on this device and sent to the host in full quality.", "success");
    }).finally(() => setJoinStage(null));
  }
  async function leaveRemote() {
    if (uploading) { report("Your track is still being sent to the host. Keep this tab open until it says it has arrived.", "info"); return; }
    const incomplete = session?.role === "host" && deliveries.some(d => !d.done);
    await run(async () => { if (!session) return; await studioApi({ action: "leave" }, session).catch(() => {}); remote.current?.close(); remote.current = null; stopRelay(); setSession(null); peopleRef.current = []; setPeople([]); setHostRecording(false); setDeliveries([]); report(incomplete ? "Session ended. Guests whose tracks were still arriving can keep sending them while this studio stays open." : "You left the remote session.", "info"); });
  }
  async function copyInvite() { if (!session?.invite) return; const link = `${invitationOrigin}/#room=${session.roomId}&invite=${session.invite}`; try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { report("Copy the invitation from the link field below.", "info"); } }
  async function chooseFolder(): Promise<FileSystemDirectoryHandle | null> {
    if (!picker) { report('For direct folder saving, open the host studio in Chrome or Edge. You can still download recordings manually.', 'info'); return null; }
    try { const handle = await picker.call(window, { mode: 'readwrite' }); setDirectory(handle); return handle; }
    catch (error) { if (!(error instanceof DOMException && error.name === 'AbortError')) report('Folder access was not granted. Choose another folder.'); return null; }
  }
  /** The microphone for the recording: a separate unprocessed capture where the browser allows it (Chrome, Edge, Firefox),
   *  so the live call keeps echo/noise processing while the recording stays natural. Follows the mute button. */
  async function recordingMic() {
    const track = streamRef.current?.getAudioTracks()[0]; if (!track) return null;
    if (singleCapture) return { stream: new MediaStream([track]), separate: false };
    try {
      const deviceId = track.getSettings().deviceId;
      const raw = await navigator.mediaDevices.getUserMedia({ audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), echoCancellation: !prefs.headphones, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 1 } } });
      raw.getAudioTracks().forEach(t => { t.enabled = micOnRef.current; });
      return { stream: raw, separate: true };
    } catch { return { stream: new MediaStream([track]), separate: false }; }
  }
  function releaseRecordingMic() { if (recMic.current?.separate) recMic.current.stream.getTracks().forEach(t => t.stop()); recMic.current = null; }
  async function startRecording() {
    const audioEngine = ensureRelayContext(); // inside the click, so the lossless recorder may run on iPhone/Safari
    // In a remote session every track is saved by the studio server on this computer, so a browser folder is optional.
    const targetDirectory = access === 'host' && picker && !directory && !session ? await chooseFolder() : directory;
    if (access === 'host' && picker && !targetDirectory && !session) return;
    await run(async () => {
      if (status !== "idle") return;
      if (access === "guest" && !session) throw new Error("Join your invited session before recording a guest track.");
      if (!micOn) throw new Error("Unmute your microphone before starting the recording.");
      const unlinked = session?.role === "host" ? people.filter(p => (modesRef.current.get(p.id) ?? "none") === "none") : [];
      if (unlinked.length && Date.now() - confirmStart.current > 15000) {
        confirmStart.current = Date.now();
        throw new Error(`${unlinked.map(p => p.name).join(", ")}: the live call isn’t connected, so you can’t hear them and they won’t be in the mixed copy. Their own track is still recorded on their device and sent here. Press Start recording again within 15 seconds to record anyway, or wait for them to connect.`);
      }
      confirmStart.current = 0;
      if (!streamRef.current) await enableMedia();
      const takeId = crypto.randomUUID(), hosting = session?.role === "host";
      let sender: TrackUploader | null = null;
      if (hosting) {
        await studioApi({ action: "state", recording: true, takeId }, session);
        const created: TrackUploader = new TrackUploader(session, takeId, state => { if (uploader.current === created) setUpload(state); }); sender = created; uploader.current = created; setUpload(sender.state());
      }
      const mic = await recordingMic(); recMic.current = mic;
      const own = hosting && streamRef.current ? new MediaStream([...(mic?.stream.getAudioTracks() ?? streamRef.current.getAudioTracks()), ...streamRef.current.getVideoTracks()]) : null;
      if (hosting) setLastTake(takeId);
      const take = new Recording({ id: takeId, title, mode, resolution: prefs.resolution, sources, directory: access === "host" ? targetDirectory : null, onWarning: message => report(message), own, singleRecorder, uploader: sender, clockOffset: () => remote.current?.clockOffset ?? 0,
        pcm: mic && audioEngine ? { stream: mic.stream, context: audioEngine } : null });
      setNotice(null);
      try { await take.start(); recorder.current = take; setStatus("recording"); setSeconds(0); setMarkers(0); void navigator.storage?.persist?.().catch(() => {}); }
      catch (error) { sender?.cancel(); releaseRecordingMic(); if (hosting) await studioApi({ action: "state", recording: false }, session).catch(() => {}); throw error; }
    });
  }
  async function startGuestTrack(takeId: string) {
    if (!session || session.role !== "guest" || status !== "idle" || guestTakeStarted.current === takeId) return;
    guestTakeStarted.current = takeId;
    try {
      const media = streamRef.current || await enableMedia();
      const sender: TrackUploader = new TrackUploader(session, takeId, state => { if (uploader.current === sender) setUpload(state); }); uploader.current = sender; setUpload(sender.state());
      const mic = await recordingMic(); recMic.current = mic;
      const own = new MediaStream([...(mic?.stream.getAudioTracks() ?? media.getAudioTracks()), ...media.getVideoTracks()]), engine = relayCtx.current;
      const take = new Recording({ id: takeId, title, mode, resolution: prefs.resolution, sources, mix: false, own, singleRecorder, uploader: sender, clockOffset: () => remote.current?.clockOffset ?? 0, onWarning: message => report(message),
        pcm: mic && engine ? { stream: mic.stream, context: engine } : null });
      await take.start(); recorder.current = take; setStatus("recording"); setSeconds(0); setMarkers(0); void navigator.storage?.persist?.().catch(() => {});
      report("Recording. Your microphone is being saved on this device and sent to the host as you talk.", "info");
    } catch (error) { uploader.current?.cancel(); releaseRecordingMic(); report(error instanceof Error ? `Your track could not start: ${error.message}` : "Your track could not start."); }
  }
  async function stopRecording() {
    if (!recorder.current || status === "saving") return; setStatus("saving");
    const remoteTake = !!uploader.current && !!session;
    try { const take = await recorder.current.stop(); setSeconds(take.duration); await refreshTakes(); if (remoteTake) report(isGuestNow() ? "Recording stopped. Keep this tab open until your track has finished arriving at the host." : `Recording stopped. Every person's track is being saved to ${recordingsDir || "the recordings folder"} on this computer.`, "success"); else report(take.diskSaved ? `Saved to your computer: ${directory?.name || 'chosen folder'}/${take.diskFolder}.` : take.diskSaved === false ? 'The folder save failed. Download your take from My recordings before closing this tab.' : take.temporary ? "This take is temporary. Download it before closing the studio." : "Saved in this browser. Download the files to keep a separate copy.", take.diskSaved ? "success" : take.temporary || take.diskSaved === false ? "error" : "success"); }
    catch (error) { report(error instanceof Error ? error.message : "Unable to save the recording. Keep this tab open."); }
    finally { if (session?.role === "host") await studioApi({ action: "state", recording: false }, session).catch(() => report("The session is offline. Leave and recreate it before recording again.")); recorder.current = null; releaseRecordingMic(); setStatus("idle"); }
  }
  function isGuestNow() { return sessionRef.current?.role === "guest" || access === "guest"; }
  // Guests record automatically while the host records, and stop when the host stops or the session ends.
  useEffect(() => {
    if (session?.role === "guest" && hostRecording && hostTake && status === "idle") void startGuestTrack(hostTake);
    if (isGuestNow() && uploader.current && (status === "recording" || status === "paused") && (!hostRecording || !session)) void stopRecording();
  });
  // Every second, per person: use the direct call while its audio arrives; otherwise the studio relay.
  // Switching back to direct waits for 4 s of steady direct audio, so it doesn't flip back and forth.
  useEffect(() => {
    if (!session) return;
    const timer = setInterval(() => {
      const relay = relayRef.current, now = Date.now(), next: Record<string, AudioRoute> = {}; let changed = false;
      for (const p of peopleRef.current) {
        const directOk = p.state === "connected" && !!p.link?.receivingAudio;
        if (directOk) { if (!directSince.current.has(p.id)) directSince.current.set(p.id, now); } else directSince.current.delete(p.id);
        const stable = directOk && now - (directSince.current.get(p.id) ?? now) >= 4000, previous = modesRef.current.get(p.id) ?? "none", fresh = !!relay?.isFresh(p.id);
        const route: AudioRoute = directOk && (stable || previous === "direct") ? "direct" : fresh ? "relay" : directOk ? "direct" : "none";
        next[p.id] = route; if (route !== previous) { modesRef.current.set(p.id, route); changed = true; }
        relay?.setMode(p.id, route === "relay" ? "relay" : "off");
        const el = remoteVideos.current.get(p.id); if (el) el.muted = route !== "direct";
      }
      for (const id of [...modesRef.current.keys()]) if (!(id in next)) { modesRef.current.delete(id); directSince.current.delete(id); changed = true; }
      if (changed) setModes(next);
      if (relayCtx.current?.state === "suspended" && Object.values(next).includes("relay")) setAudioBlocked(true);
    }, 1000);
    return () => clearInterval(timer);
  }, [session]);
  function toggleMonitor() {
    if (monitorRef.current) { monitorRef.current.source.disconnect(); void monitorRef.current.ctx.close().catch(() => {}); monitorRef.current = null; setMonitorOn(false); return; }
    const current = streamRef.current; if (!current?.getAudioTracks().length) { report("Turn on your microphone first."); return; }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext; if (!AC) return;
    const ctx = new AC(), source = ctx.createMediaStreamSource(new MediaStream(current.getAudioTracks())); source.connect(ctx.destination); void ctx.resume().catch(() => {});
    monitorRef.current = { ctx, source }; setMonitorOn(true);
    report("You’ll now hear your own microphone. Wear headphones, or you’ll get loud feedback. Tap the headphones button again to stop.", "info");
  }
  useEffect(() => { // keep hearing yourself after switching microphones
    const m = monitorRef.current; if (!m || !stream?.getAudioTracks().length) return;
    m.source.disconnect(); m.source = m.ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks())); m.source.connect(m.ctx.destination);
  }, [stream]);
  useEffect(() => () => { monitorRef.current?.source.disconnect(); void monitorRef.current?.ctx.close().catch(() => {}); relayRef.current?.close(); void relayCtx.current?.close().catch(() => {}); }, []);
  useEffect(() => { (window as unknown as { __studio: unknown }).__studio = { relay: () => relayRef.current?.stats() ?? null, routes: () => Object.fromEntries(modesRef.current) }; }, []);
  // Finished files for the last remote take: poll status; build the final mix automatically once every voice track has arrived.
  useEffect(() => {
    if (access !== "host" || !lastTake || status !== "idle") return;
    let active = true;
    const tick = async () => {
      try {
        const res = await fetch(`/api/final?take=${lastTake}`, { cache: "no-store" }); if (!res.ok) return;
        const s = await res.json() as FinalStatus; if (!active) return; setFinals(s);
        if (s.mix.state === "idle" && s.voices.length && s.voices.every(v => v.done) && !autoMixed.current.has(lastTake)) { autoMixed.current.add(lastTake); void finalAction("mix"); }
      } catch { /* the studio server is on this computer; retry next tick */ }
    };
    void tick(); const timer = setInterval(tick, 2000); return () => { active = false; clearInterval(timer); };
  }, [access, lastTake, status]); // eslint-disable-line react-hooks/exhaustive-deps
  async function finalAction(what: "mix" | "video") {
    if (!lastTake) return;
    try { const res = await fetch("/api/final", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ take: lastTake, what }) }); const data = await res.json(); if (data.mix) setFinals(data); if (!res.ok) report(data.error || "Couldn’t start that.", "info"); }
    catch { report("The studio server didn’t respond. Is the launcher window still open?"); }
  }
  function pauseResume() { if (!recorder.current) return; if (status === "recording") { recorder.current.pause(); setStatus("paused"); } else if (status === "paused") { recorder.current.resume(); setStatus("recording"); } }
  function addMarker() { if (!recorder.current || status === "idle") return; recorder.current.marker(`Chapter ${markers + 1}`); setMarkers(v => v + 1); report(`Chapter ${markers + 1} marked at ${clock(seconds)}.`, "info"); }
  async function exportTake(take: Take, kind: string) { await run(async () => { const blob = await takeBlob(take, kind); if (!blob.size) throw new Error("There are no saved chunks for this track."); const mime = take.tracks.find(t => t.kind === kind)!.mime; downloadBlob(blob, `${safeName(take.title)}-${kind}.${extension(mime, kind)}`); }); }
  async function previewTake(take: Take, kind: string) { await run(async () => { const blob = await takeBlob(take, kind); if (!blob.size) throw new Error("No saved media is available."); setPlayback({ take, kind, url: URL.createObjectURL(blob) }); }); }
  function exportMarkers(take: Take) { downloadBlob(new Blob([JSON.stringify({ title: take.title, duration: take.duration, chapters: take.markers }, null, 2)], { type: "application/json" }), `${safeName(take.title)}-chapters.json`); }
  const recording = status !== "idle", isGuest = access === "guest" || session?.role === "guest", connected = people.filter(p => p.state === "connected" || modes[p.id] === "relay").length;
  const modalNotice = notice && <div className={`notice in-modal ${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}><span>{notice.kind === "success" ? <CheckCircle2 size={16} /> : <Radio size={16} />}{notice.message}</span></div>;
  const hostPerson = people.find(p => p.role === "host"), hostRoute: AudioRoute = hostPerson ? modes[hostPerson.id] ?? "none" : "none", inGuestSession = isGuest && !!session;
  const trackStatus = (r: Person["report"]) => !r ? "No status yet" : r.error ? `Problem: ${r.error}` : r.delivered ? "Track arrived ✓" : r.recording ? `Recording · ${r.chunks ?? 0} chunks${r.pendingBytes ? ` · ${size(r.pendingBytes)} waiting to send` : ""}` : r.pendingBytes ? `Sending · ${size(r.pendingBytes)} to go` : "Waiting for you to record";
  const latest = takes.slice(0, 3), totalDuration = takes.reduce((sum, t) => sum + t.duration, 0);
  const badge = status === "saving" ? "Saving your take" : status === "paused" ? "Recording paused" : status === "recording" ? "Recording" : stream ? "Ready to record" : "Not connected";

  if (checkPage) return <div className="access-screen"><main className="access-card check-page"><div className="access-brand"><span className="brand-mark"><AudioLines size={25} /></span><span>{prefs.brand}<small>MICROPHONE & CAMERA CHECK</small></span></div>
    <h1>Let’s check your <span>microphone.</span></h1><p className="access-intro">Takes 30 seconds. Use the same phone or computer, and the same browser, you’ll join from.</p>
    <div className="mode-switch check-mode" aria-label="What to check"><button className={checkMode === "audio" ? "active" : ""} onClick={() => setCheckMode("audio")}><Mic size={15} /> Microphone</button><button className={checkMode === "video" ? "active" : ""} onClick={() => setCheckMode("video")}><Video size={15} /> Microphone + camera</button></div>
    <DeviceCheck key={checkMode} mode={checkMode} processing={true} />
    <p className="access-credit">When everything is green, open the invitation link your host sent you.</p></main></div>;
  if (access === "loading") return <div className="access-loading"><AudioLines size={35}/><p>Opening your studio…</p></div>;
  const closeHelp = () => { setHelpOpen(null); if (location.hash.startsWith("#help")) history.replaceState(null, "", location.pathname + location.search); };
  const helpDetails = () => diagnosticText(deviceEnv, { Page: access === "host" ? "host studio" : session ? "guest in session" : invitation ? "guest, not joined yet" : "sign-in screen", ...(session ? { Session: `${session.mode} · ${people.length + 1} people · call ${people.map(p => `${p.name}: ${modes[p.id] ?? "none"}`).join(", ") || "nobody else yet"}` } : {}), ...(mediaProblem ? { Problem: `${mediaProblem.code} — ${mediaProblem.raw}` } : {}), ...(upload?.error ? { Upload: upload.error } : {}), Microphone: stream ? (micOn ? "on" : "muted") : "not started" }).slice(0, 3800);
  const helpLayer = helpOpen !== null && <HelpCenter key={`${helpOpen}-${helpVisit}`} start={helpOpen} onClose={closeHelp} isHost={access === "host"} name={prefs.name || (access === "host" ? "Host" : "Guest")} details={helpDetails} shareOrigin={guestOrigin || location.origin} reportContext={session ? { roomId: session.roomId, peerId: session.peerId, token: session.token } : invitation ? { roomId: invitation.roomId, invite: invitation.invite } : null} />;
  if (access === "signed-out") return <>{helpLayer}<Access help={setHelpOpen} guestOnly={guestOnly} brand={prefs.brand} creator={prefs.creator} recordings={() => { setAccess("guest"); setPage("recordings"); }} signedIn={() => { setAccess("host"); setNotice(null); }} join={(roomId, invite) => { setInvitation({ roomId, invite }); setPrefs(p => ({ ...p, name: "" })); setConsent(false); setModal("join"); setAccess("guest"); }} /></>;
  return <div className="app-shell">
    <aside className="sidebar">
      <a href="/" className="brand" onClick={e => { e.preventDefault(); if (!recording && !session) setPage("studio"); }}><span className="brand-mark"><AudioLines size={24} /></span><span>{prefs.brand}<small>YOUR RECORDING SPACE</small></span></a>
      <div className="workspace-label"><span className="workspace-avatar">{prefs.creator.slice(0, 1)}</span><div>My workspace<small>Private studio</small></div><ShieldCheck size={15} /></div>
      <div className="nav-label">WORKSPACE</div>
      {!inGuestSession && <nav aria-label="Main navigation"><button className={page === "studio" ? "selected" : ""} onClick={() => setPage("studio")}><Radio size={19} /> Recording studio <span className="nav-dot" /></button><button className={page === "recordings" ? "selected" : ""} disabled={recording || !!session} onClick={() => setPage("recordings")}><Folder size={19} /> My recordings <span className="nav-count">{takes.length}</span></button><button className={page === "settings" ? "selected" : ""} disabled={recording || !!session} onClick={() => setPage("settings")}><Settings2 size={19} /> Studio settings</button></nav>}
      <nav aria-label="Help"><button onClick={() => setHelpOpen(access === "host" && openReports ? "reports" : "")}><BookOpen size={19} /> Help & support{access === "host" && openReports > 0 && <span className="nav-count" title="Open problem reports">{openReports}</span>}</button></nav>
      <div className="sidebar-note"><span className="tiny-star">✳</span><h3>Your voice. Your studio.</h3><p>Good conversations deserve a place of their own.</p><button onClick={() => setModal("help")}>A quick studio tour <ArrowUpRight size={15} /></button></div>
      <div className="author"><span className="author-avatar">{prefs.creator.split(" ").map(s => s[0]).slice(0, 2).join("")}</span><div><small>CREATED & DIRECTED BY</small><strong>{prefs.creator}</strong></div><button aria-label="Edit creator credit" className="icon-button" disabled={recording || !!session} onClick={() => setPage("settings")}><MoreHorizontal size={18} /></button></div>
    </aside>
    <div className="main-shell">
      <header className="topbar"><div className="breadcrumb">Workspace <ChevronRight size={14} /><span>{page === "studio" ? "Recording studio" : page === "recordings" ? "My recordings" : "Studio settings"}</span></div><div className="top-actions"><span className="local-badge"><span /> Saved on your device</span><button className="icon-button" aria-label="Help and support" onClick={() => setHelpOpen("")}><HelpCircle size={19} /></button><a className="icon-button" href="/" target="_blank" rel="noopener noreferrer" aria-label="Open studio in its own tab"><ArrowUpRight size={18} /></a><span className="profile-circle">{prefs.name.slice(0, 1)}</span>{access === "host" && <button className="text-button" disabled={recording || !!session || busy} onClick={() => void run(async () => { await fetch("/api/auth/logout", { method: "POST" }); streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = null; setStream(null); setAccess("signed-out"); })}>Sign out</button>}{access === "guest" && !session && <button className="text-button" disabled={recording || busy} onClick={() => { setAccess("signed-out"); setPage("studio"); }}>Host sign-in</button>}</div></header>
      <main>
        {notice && <div className={`notice ${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}><span>{notice.kind === "success" ? <CheckCircle2 size={18} /> : <Radio size={18} />}{notice.message}</span><button onClick={() => setNotice(null)} className="icon-button" aria-label="Dismiss notice"><X size={17} /></button></div>}
        {page === "studio" && <>
          <div className="page-heading">{inGuestSession ? <div><div className="eyebrow">GUEST STUDIO · {title.toUpperCase()}</div><h1>Welcome, <span>{prefs.name || "guest"}.</span></h1><p>{hostPerson ? `${hostPerson.name} controls recording.` : "Your host controls recording."} Keep this tab open and in front until your track has arrived.</p></div> : <div><div className="eyebrow">LET’S MAKE SOMETHING GOOD</div><h1>Ready when <span>you are.</span></h1><p>A solo thought or a shared conversation. Make it yours.</p></div>}{access === "host" && <button className="button secondary" disabled={recording || busy || access !== "host"} onClick={() => { if (access !== "host") { report("Only a signed-in host can create a session."); return; } setModal("invite"); }}><Users size={17} /> {session ? "Session invite" : "Invite guests"}<Plus size={15} /></button>}</div>
          <div className="studio-layout"><section className="studio-main">
            <div className="session-bar"><div className="session-title"><span className="session-tag">SESSION {String(takes.length + 1).padStart(2, "0")}</span><input aria-label="Episode title" maxLength={100} value={title} disabled={recording || !!session} onChange={e => setTitle(e.target.value)} /></div>{inGuestSession ? <span className="stage-quality guest-format">{mode === "video" ? "VIDEO SESSION" : "AUDIO SESSION"}</span> : <div className="mode-switch" aria-label="Recording mode"><button aria-pressed={mode === "video"} className={mode === "video" ? "active" : ""} disabled={recording || !!session || busy} onClick={() => void changeMode("video")}><Video size={15} /> Video</button><button aria-pressed={mode === "audio"} className={mode === "audio" ? "active" : ""} disabled={recording || !!session || busy} onClick={() => void changeMode("audio")}><Mic size={15} /> Audio</button></div>}</div>
            {mediaProblem && modal !== "join" && <ProblemCard problem={mediaProblem} onRetry={() => void run(async () => { await enableMedia(); })} onCopy={async () => setProblemCopied(await copyText(diagnosticText(deviceEnv, { Problem: `${mediaProblem.code} — ${mediaProblem.raw}` })))} copied={problemCopied} onHelp={setHelpOpen} />}
            <div className={`stage ${people.length ? "with-guests" : ""}`}>
              <div className="stage-top"><span className={`stage-status ${status === "recording" ? "live" : stream ? "ready" : ""}`}><span />{badge}</span><span className="stage-quality">{mode === "audio" ? "AUDIO ONLY" : `${prefs.resolution}P · 16:9`}</span></div>
              <div className={`participant-grid count-${people.length + 1}`}><div className="participant local-participant">
                {stream && mode === "video" && camOn ? <StreamVideo stream={stream} muted register={registerLocal} /> : <div className="empty-preview"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="microphone-orb">{mode === "video" && !stream ? <Video size={32} strokeWidth={1.5} /> : <Mic size={33} strokeWidth={1.5} />}</div><h2>{stream ? (mode === "audio" ? "Let your voice do the talking." : "Camera is off") : "The stage is yours."}</h2><p>{stream ? "Your microphone is connected." : "Connect your microphone and make yourself heard."}</p>{!stream && <button className="button lime" onClick={() => void run(async () => { await enableMedia(); })} disabled={busy}>{busy ? <Loader2 className="spin" size={17} /> : mode === "video" ? <Video size={17} /> : <Mic size={17} />}Enable {mode === "video" ? "camera & mic" : "microphone"}</button>}<Waveform level={level} active={!!stream && micOn} /></div>}
                {stream && <span className="person-label"><span className={`presence-dot ${micOn ? "" : "off"}`} />{prefs.name || "You"}<small>You{session?.role === "host" ? " · Host" : ""}</small>{!micOn && <MicOff size={13} />}</span>}
              </div>{people.map(person => <div className="participant guest-participant" key={person.id}>{person.stream && person.stream.getTracks().length ? <><StreamVideo stream={person.stream} onBlocked={() => setAudioBlocked(true)} register={el => { if (el) remoteVideos.current.set(person.id, el); else remoteVideos.current.delete(person.id); }} />{!person.stream.getVideoTracks().some(t => !t.muted && t.readyState === "live") && <div className="guest-audio-avatar"><span className="guest-initial">{person.name.slice(0, 1)}</span><Mic size={17} /></div>}</> : <div className="guest-connecting"><span className="guest-initial">{person.name.slice(0, 1)}</span><p>{person.state === "failed" ? "Connection failed" : "Connecting…"}</p></div>}<span className="person-label"><span className={`presence-dot ${person.state === "connected" ? "" : "off"}`} />{person.name}<small>{person.state === "connected" ? person.role : person.state}</small></span></div>)}</div>
              {audioBlocked && people.length > 0 && <button className="sound-banner" onClick={hearGuests}><Volume2 size={18} /> Tap to turn on sound</button>}
              {isGuest && hostRecording && <div className="host-recording"><Circle size={10} fill="currentColor" /> The host is recording this conversation</div>}
              <div className="stage-bottom"><span><ShieldCheck size={14} />{session ? `${connected + 1} in the studio · Private session` : "Just you. No rush."}</span><span className="stage-timer">{clock(seconds)}</span></div>
            </div>
            <div className="transport"><div className="device-toggles"><button className={`control ${!micOn ? "muted" : ""}`} aria-label={micOn ? "Mute microphone" : "Unmute microphone"} aria-pressed={!micOn} disabled={!stream || busy} onClick={() => { const next = !micOn; setMicOn(next); streamRef.current?.getAudioTracks().forEach(t => { t.enabled = next; }); recMic.current?.stream.getAudioTracks().forEach(t => { t.enabled = next; }); }}>{micOn ? <Mic size={19} /> : <MicOff size={19} />}</button>{mode === "video" && <button className={`control ${!camOn ? "muted" : ""}`} aria-label={camOn ? "Turn camera off" : "Turn camera on"} aria-pressed={!camOn} disabled={!stream || busy} onClick={() => { const next = !camOn; setCamOn(next); streamRef.current?.getVideoTracks().forEach(t => { t.enabled = next; }); }}>{camOn ? <Video size={19} /> : <VideoOff size={19} />}</button>}<button className={`control ${monitorOn ? "active" : ""}`} aria-pressed={monitorOn} aria-label={monitorOn ? "Stop hearing myself" : "Hear myself (use headphones)"} title={monitorOn ? "Stop hearing myself" : "Hear myself — use headphones"} disabled={!stream} onClick={toggleMonitor}><Headphones size={19} /></button></div><div className="record-controls">{isGuest ? <span className={`guest-record-state ${recording ? "live" : ""}`} role="status"><span className="record-dot" />{status === "saving" ? "Saving your track…" : recording ? "Recording your track" : session ? "Starts when the host records" : "Join a session to record"}</span> : status === "idle" ? <button className="record-button" onClick={() => void startRecording()} disabled={busy || uploading}><span className="record-dot" />{busy ? "Preparing…" : uploading ? "Delivering last take…" : "Start recording"}</button> : <>{!session && <button className="control" onClick={pauseResume} disabled={status === "saving"} aria-label={status === "paused" ? "Resume recording" : "Pause recording"}>{status === "paused" ? <Play size={19} /> : <Pause size={19} />}</button>}<button className="record-button recording" onClick={() => void stopRecording()} disabled={status === "saving"}>{status === "saving" ? <Loader2 size={17} className="spin" /> : <Square size={15} fill="currentColor" />}{status === "saving" ? "Saving…" : "Stop & save"}</button></>}</div><button className="marker-button" disabled={!recording || status === "saving" || isGuest} onClick={addMarker} title="Add a chapter marker"><Flag size={17} /><span>Mark chapter</span>{markers > 0 && <small>{markers}</small>}</button></div>
            {(upload || (session?.role === "host" && deliveries.length > 0)) && <div className={`delivery-panel ${upload?.error ? "error" : ""}`} role="status" aria-live="polite">
              {upload && <p className="delivery-own">{upload.error ? upload.error : upload.finished ? (isGuest ? "Your track has arrived safely on the host's computer. You can leave now." : "Your own track is saved on this computer.") : `${isGuest ? "Sending your track to the host" : "Saving your track"}${upload.pendingChunks ? ` · ${size(upload.pendingBytes)} to go` : " · up to date"}${upload.retrying ? " · connection interrupted, retrying…" : ""}`}</p>}
              {session?.role === "host" && deliveries.length > 0 && <><p className="delivery-heading">Tracks on this computer{recordingsDir ? <small>{recordingsDir}</small> : null}</p><ul className="delivery-list">{deliveries.map(d => <li key={`${d.peerId}-${d.kind}`}><span>{d.name} · {deliveryLabel(d.kind)}</span><span className={d.done ? "done" : ""}>{d.done ? <><Check size={13} /> {size(d.bytes)}</> : `${hostRecording ? "receiving" : "finishing"} · ${size(d.bytes)}`}</span></li>)}</ul>{!hostRecording && people.some(p => !deliveries.some(d => d.peerId === p.id)) && <p className="delivery-warning">No track has arrived yet from {people.filter(p => !deliveries.some(d => d.peerId === p.id)).map(p => p.name).join(", ")}.</p>}</>}
            </div>}
            {access === "host" && finals && !recording && <div className="finals-panel">
              <p className="delivery-heading">Finished files <button className="help-link" aria-label="Help: finished files" onClick={() => setHelpOpen("finished-files")}>?</button><small>{finals.folder}</small></p>
              <div className="final-row"><div><strong>Final mix (best audio)</strong><small>{finals.mix.state === "done" ? `final-mix.wav · ${timeText(finals.mix.result?.duration ?? 0)} · ${finals.mix.result?.tracks?.map(t => t.name).join(" + ")}` : finals.mix.state === "running" ? `Lining up and balancing voices… ${Math.round((finals.mix.progress ?? 0) * 100)}%` : finals.mix.state === "error" ? finals.mix.error : finals.voices.length ? `Waiting for every voice track to arrive (${finals.voices.filter(v => v.done).length}/${finals.voices.length})` : "No lossless voice tracks in this take."}</small></div>
                {finals.mix.state === "running" ? <Loader2 size={16} className="spin" /> : <button className="button small secondary" disabled={!finals.voices.some(v => v.done)} onClick={() => void finalAction("mix")}>{finals.mix.state === "done" ? (finals.stale ? "Rebuild (new track)" : "Rebuild") : finals.mix.state === "error" ? "Try again" : "Build now"}</button>}</div>
              {finals.mix.state === "done" && <audio className="final-player" controls preload="none" src={`/api/final/file?take=${lastTake}&name=final-mix.wav&v=${finals.mix.result?.built ?? 0}`} />}
              {finals.voices.length > 0 && people.some(p => !finals.voices.some(v => v.name === p.name)) && <p className="delivery-warning">No lossless voice track from {people.filter(p => !finals.voices.some(v => v.name === p.name)).map(p => p.name).join(", ")}; their compressed copy is in the folder.</p>}
              {finals.cameras.length > 0 && <><div className="final-row"><div><strong>Final video</strong><small>{finals.video.state === "done" ? `final-video.mp4 · everyone side by side, synced to the final mix` : finals.video.state === "running" ? `Building video… ${Math.round((finals.video.progress ?? 0) * 100)}% (this can take a while)` : finals.video.state === "error" ? finals.video.error : !finals.ffmpeg ? "Needs the free ffmpeg tool on this computer (see below)." : finals.mix.state !== "done" ? "Available once the final mix is ready." : `${finals.cameras.filter(c => c.done).length} camera recording(s) ready.`}</small></div>
                {finals.video.state === "running" ? <Loader2 size={16} className="spin" /> : <button className="button small secondary" disabled={!finals.ffmpeg || finals.mix.state !== "done" || !finals.cameras.some(c => c.done)} onClick={() => void finalAction("video")}>{finals.video.state === "done" ? "Rebuild" : "Make final video"}</button>}</div>
                {!finals.ffmpeg && <ol className="ffmpeg-steps"><li>{/Mac/i.test(ua) ? <>Open Terminal and run <code>brew install ffmpeg</code> (needs Homebrew from brew.sh).</> : <>Open Command Prompt and run <code>winget install --id Gyan.FFmpeg -e</code></>}</li><li>Come back here: the button turns on by itself within a few seconds. If it doesn’t, close the launcher window and start it again.</li></ol>}
                {finals.video.state === "done" && <video className="final-player" controls preload="none" src={`/api/final/file?take=${lastTake}&name=final-video.mp4&v=${finals.video.result?.built ?? 0}`} />}</>}
            </div>}
            <div className="record-footnote"><span>{isGuest ? "When the host records, your own mic (and camera) is saved here and sent to the host in full quality." : mode === "video" ? "Video + a separate audio file. One session, two possibilities." : "Audio recording. A little less screen, a lot more voice."}</span><span><span className="tiny-dot" /> {recording ? "Saving chunks as you go" : "Local recording"}</span></div>
            {session && <div className="session-connected"><span><Link2 size={16} />{session.role === "host" ? "Your guest room is open" : "You’re in a guest room"}<small>Up to 4 people · check connections before recording</small></span>{connected > 0 && <button className="text-button" onClick={hearGuests}><Volume2 size={14} /> {isGuest ? "Hear the host" : "Hear guests"}</button>}<button className="text-button" disabled={(recording && !isGuest) || busy || (isGuest && (uploading || recording))} title={isGuest && uploading ? "Wait until your track has arrived at the host" : undefined} onClick={() => void leaveRemote()}>{isGuest ? "Leave room" : "End session"}</button></div>}
            {session?.role === "host" && attempts.length > 0 && <div className="join-problems"><p className="delivery-heading">Guests who couldn’t start their microphone</p>{attempts.map(a => { const summary = /Summary: (.*)/.exec(a.report)?.[1] || /Problem: (.*)/.exec(a.report)?.[1] || "Unknown problem", device = /Device: (.*)/.exec(a.report)?.[1] || ""; return <details key={a.id}><summary><strong>{a.name}</strong> · {device} · {new Date(a.created).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}<span>{summary}</span></summary><pre>{a.report}</pre></details>; })}<p className="muted-copy">They were shown step-by-step fixes on their screen. You can also send them the microphone check link from Session invite.</p></div>}
            {session?.role === "host" && people.length > 0 && <div className="guest-status"><p className="delivery-heading">Guest status <button className="help-link" aria-label="Help: guest status" onClick={() => setHelpOpen("guest-status")}>?</button></p>{people.map(p => { const r = p.report, theyHear = r?.links && session ? r.links[session.peerId]?.hearing : undefined; return <div className="guest-status-row" key={p.id}>
              <div className="guest-status-name"><strong>{p.name}</strong><small>{r?.platform || "Waiting for first status…"}{p.reportAge != null && p.reportAge > 10000 ? " · status is stale" : ""}</small></div>
              <dl>
                <div><dt>Live call</dt><dd className={modes[p.id] === "relay" || p.state === "connected" ? "ok" : p.state === "failed" ? "bad" : ""}>{modes[p.id] === "relay" ? "Connected via studio relay" : p.state === "connected" ? `Connected${p.link?.route ? ` (${p.link.route})` : ""}` : p.state === "failed" ? "Direct call failed – trying relay" : "Connecting…"}</dd></div>
                <div><dt>You hear them</dt><dd className={modes[p.id] === "relay" || p.link?.receivingAudio ? "ok" : "bad"}>{modes[p.id] === "relay" ? "Audio arriving (relay)" : p.link?.receivingAudio ? "Audio arriving" : "No audio arriving"}</dd></div>
                <div><dt>They hear you</dt><dd className={theyHear ? "ok" : theyHear === false ? "bad" : ""}>{theyHear === undefined ? "Unknown" : theyHear ? "Yes" : "No"}</dd></div>
                <div><dt>Their mic</dt><dd className={r?.mic === "live" ? "ok" : r ? "bad" : ""}>{!r ? "Unknown" : r.mic === "live" ? `On${(r.level ?? 0) > 0.05 ? " · speaking" : ""}` : r.mic === "muted" ? "Muted" : r.mic === "interrupted" ? "Interrupted (app in background?)" : r.mic === "ended" ? "Stopped" : "None"}</dd></div>
                <div><dt>Their track</dt><dd className={r?.error ? "bad" : r?.delivered || r?.recording ? "ok" : ""}>{trackStatus(r)}</dd></div>
              </dl></div>; })}
              {people.some(p => (modes[p.id] ?? "none") === "none") && <p className="delivery-warning">No audio route yet to {people.filter(p => (modes[p.id] ?? "none") === "none").map(p => p.name).join(", ")}. It normally appears within a few seconds through the studio relay; if not, ask them to leave and rejoin. Their own track is still recorded and sent.</p>}
            </div>}
          </section><aside className={`device-panel ${inGuestSession ? "guest-panel" : ""}`}>
            {inGuestSession ? <><div className="panel-heading"><h2>Your checklist</h2><ShieldCheck size={17} /></div><p className="panel-subtitle">Everything green means the host is getting you.</p>
              <ol className="guest-checklist">
                <li className="ok"><span>✓</span><div><strong>Joined as {prefs.name}</strong><small>{platformName()}</small></div></li>
                <li className={!micOn ? "bad" : level > 0.05 ? "ok" : ""}><span>{!micOn ? "!" : level > 0.05 ? "✓" : "2"}</span><div><strong>{!micOn ? "Your mic is muted" : level > 0.05 ? "We can hear your mic" : "Say something to test your mic"}</strong><small>{!micOn ? "Tap the microphone button below to unmute." : "Watch the level meter move when you talk."}</small></div></li>
                <li className={hostRoute !== "none" ? "ok" : ""}><span>{hostRoute !== "none" ? "✓" : "3"}</span><div><strong>{hostRoute === "relay" ? "Live call connected (via the studio relay)" : hostRoute === "direct" ? `Live call connected${hostPerson?.link?.route === "relay" ? " (via relay)" : ""}` : "Connecting to the host…"}</strong><small>{hostRoute === "relay" ? "Your network blocks a direct call, so audio goes through the host’s studio. A small delay is normal." : "This is the live conversation."}</small></div></li>
                <li className={hostRoute !== "none" && !audioBlocked ? "ok" : ""}><span>{hostRoute !== "none" && !audioBlocked ? "✓" : "4"}</span><div><strong>{audioBlocked ? "Sound is blocked by your browser" : hostRoute !== "none" ? "Host audio is arriving" : "Waiting for the host’s audio"}</strong><small>Can’t hear them? <button className="inline-link" onClick={hearGuests}>Turn on sound</button>{isPhone ? " and check your silent switch/volume." : " and check your volume."}</small></div></li>
                <li className={upload?.error ? "bad" : upload?.finished ? "ok" : recording ? "live" : ""}><span>{upload?.error ? "!" : upload?.finished ? "✓" : "5"}</span><div><strong>{upload?.error ? "Your track has a problem" : upload?.finished ? "Your track arrived at the host" : recording ? "Recording your track" : uploading ? "Sending your track…" : "Recording starts when the host presses record"}</strong><small>{upload?.error ? upload.error : recording || uploading ? `${upload && upload.pendingBytes ? `${size(upload.pendingBytes)} waiting to send. ` : ""}Keep this tab open and in front.` : "You don’t need to press anything."}</small></div></li>
              </ol>
              <button className="text-button guest-help-toggle" onClick={() => setShowGuestHelp(v => !v)}><HelpCircle size={14} /> {showGuestHelp ? "Hide tips" : "Something not working?"}</button>
              {showGuestHelp && <ul className="guest-help"><li>Wear headphones so the host doesn’t hear themselves.</li><li>No sound from the host: tap “Turn on sound”, raise volume{isPhone ? ", flip off silent mode" : ""}.</li><li>Mic not working: {permissionHelp()}</li><li>Use a different microphone? Pick it below (not while recording).</li><li>Keep this page open and the screen on. {isPhone ? "Don’t switch apps while recording; the phone pauses the microphone." : "Don’t close the tab until your track has arrived."}</li><li>Still stuck: leave the room and open the invitation again.</li><li><button className="inline-link" onClick={() => setHelpOpen("trouble-cant-hear")}>Open Help</button> for step-by-step fixes, or <button className="inline-link" onClick={() => setHelpOpen("report")}>tell your host what’s wrong</button>.</li></ul>}
            </> : <><div className="panel-heading"><h2>Set the scene</h2><Settings2 size={17} /></div><p className="panel-subtitle">A few details before you hit record.</p></>}
            {access === 'host' && <div className="folder-save"><label className="field-label">SAVE ON HOST COMPUTER</label><button className="button secondary full-width" disabled={recording || busy} onClick={() => void chooseFolder()}><Folder size={16}/>{directory ? 'Change recording folder' : 'Choose recording folder'}</button><p className="muted-copy">{session ? `Remote session: every person's own track${recordingsDir ? ` is saved to ${recordingsDir}` : " is saved in the app's recordings folder"}. A chosen folder also gets the mixed copy.` : directory ? `Folder: ${directory.name}. Finished audio/video files save here when you stop.` : picker ? 'Choose a folder before recording. Audio/video files save there when you stop.' : 'Use Chrome or Edge for direct folder saving, or download each take manually.'}</p></div>}
            {!inGuestSession && <><label className="field-label" htmlFor="display-name">YOUR DISPLAY NAME</label><input id="display-name" value={prefs.name} maxLength={40} disabled={!!session || recording} onChange={e => setPrefs({ ...prefs, name: e.target.value })} /></>}
            <label className="field-label" htmlFor="mic-select"><Mic size={14} /> MICROPHONE</label><select id="mic-select" value={micId} disabled={recording || busy} onChange={e => { const value = e.target.value; setMicId(value); if (stream) void run(async () => { const next = await enableMedia(mode, value, cameraId); await remote.current?.replaceLocal(next); relayRef.current?.setLocal(next); }); }}><option value="">System default microphone</option>{devices.filter(d => d.kind === "audioinput").map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}</select>
            <div className="input-meter"><div className="meter-label"><span>Input level</span><span>{!stream ? "Connect to check" : !micOn ? "Muted" : level > .75 ? "A little loud" : level > .05 ? "Looking good" : "Say something"}</span></div><div className="meter-bars" aria-label={`Microphone input level ${Math.round(level * 100)} percent`}>{Array.from({ length: 24 }, (_, i) => <span key={i} className={i / 24 < level && micOn ? i > 19 ? "hot" : "lit" : ""} />)}</div></div>
            {mode === "video" && <><label className="field-label" htmlFor="camera-select"><Video size={14} /> CAMERA</label><select id="camera-select" value={cameraId} disabled={recording || busy} onChange={e => { const value = e.target.value; setCameraId(value); if (stream) void run(async () => { const next = await enableMedia(mode, micId, value); await remote.current?.replaceLocal(next); relayRef.current?.setLocal(next); }); }}><option value="">System default camera</option>{devices.filter(d => d.kind === "videoinput").map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}</select>{!inGuestSession && <><label className="field-label" htmlFor="quality-select">RECORDING QUALITY</label><select id="quality-select" value={prefs.resolution} disabled={recording || !!session} onChange={e => { const next = Number(e.target.value); setPrefs({ ...prefs, resolution: next }); }}><option value={720}>720p · Balanced</option><option value={1080}>1080p · Higher quality</option></select></>}</>}
            <div className="headphone-tip"><Headphones size={22} /><div><strong>Headphones make a difference.</strong><p>Wear them with remote guests to keep the conversation clear.</p></div></div>
            {!inGuestSession && <div className="storage-card"><span><Folder size={15} /> DEVICE STORAGE</span><strong>{storage === null ? "Saved in this browser" : `${size(storage)} available`}</strong><p>Download important takes. Clearing browser data removes local recordings.</p></div>}
            {!session && <button className="join-button" disabled={!!session || recording || busy} onClick={() => { setInvitation(null); setConsent(false); setModal("join"); }}><Link2 size={16} /> Have a session link? <ArrowUpRight size={14} /></button>}
          </aside></div>
          <section className="recent-section"><div className="section-heading"><h2>Fresh from the studio <span>{takes.length}</span></h2><button className="text-button" disabled={recording || !!session} onClick={() => setPage("recordings")}>All recordings <ArrowUpRight size={15} /></button></div>{latest.length ? <div className="take-list">{latest.map(take => <div className="take-row" key={take.id}><span className={`take-icon ${take.mode}`}>{take.mode === "video" ? <Film size={21} /> : <AudioLines size={21} />}</span><div className="take-description"><strong>{take.title}</strong><small>{new Date(take.created).toLocaleDateString(undefined, { day: "numeric", month: "short" })} · {clock(take.duration)} · {size(take.bytes)}{take.status !== "complete" ? " · Interrupted" : ""}{take.temporary ? " · Temporary" : ""}</small></div><button className="icon-button" disabled={busy} aria-label={`Play ${take.title}`} onClick={() => void previewTake(take, previewKind(take))}><Play size={18} /></button>{take.tracks.map(track => <button key={track.kind} className="button small secondary" disabled={busy} onClick={() => void exportTake(take, track.kind)}><Download size={14} /><span>{trackLabel(track.kind)}</span></button>)}</div>)}</div> : <div className="recordings-empty"><span className="empty-folder"><Folder size={23} /></span><div><strong>Your first take belongs here.</strong><p>Hit record. We’ll keep your work in this browser.</p></div><span className="empty-dots">•••</span></div>}</section>
        </>}
        {page === "recordings" && <><div className="page-heading"><div><div className="eyebrow">THE CONVERSATIONS YOU KEEP</div><h1>Made in <span>your studio.</span></h1><p>{takes.length} takes · {clock(totalDuration)} recorded · stored on this device</p></div><button className="button lime" onClick={() => setPage("studio")}><Plus size={17} /> New recording</button></div><div className="library-note"><ShieldCheck size={18} /><p>These recordings live in this browser on this device. Download your files to back them up or share them with your team.</p></div>{takes.length ? <div className="recording-grid">{takes.map(take => <article className="recording-card" key={take.id}><button className={`take-cover ${take.mode}`} onClick={() => void previewTake(take, previewKind(take))} disabled={busy} aria-label={`Play ${take.title}`}>{take.mode === "video" ? <Film size={38} strokeWidth={1.2} /> : <AudioLines size={42} strokeWidth={1.2} />}<span className="cover-play"><Play size={18} fill="currentColor" /></span><span className="cover-duration">{clock(take.duration)}</span></button><div className="recording-details"><div className="recording-meta"><span>{take.mode === "video" ? "VIDEO + AUDIO" : "AUDIO"}</span><span>{size(take.bytes)}</span></div><h2>{take.title}</h2><p>{new Date(take.created).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</p>{take.status !== "complete" && <p className="recovery-note">Interrupted take. Saved chunks may need repair before playback.</p>}{take.diskSaved && <p className="recovery-note">Saved to your chosen computer folder.</p>}{take.temporary && !take.diskSaved && <p className="recovery-note">Temporary: download before closing this tab.</p>}<div className="card-downloads">{take.tracks.map(track => <button key={track.kind} className="button small secondary" disabled={busy} onClick={() => void exportTake(take, track.kind)}><Download size={14} /> {trackLabel(track.kind)}</button>)}<button className="icon-button" aria-label={`Delete ${take.title}`} onClick={() => setConfirmDelete(take)}><Trash2 size={16} /></button></div>{take.markers.length > 0 && <button className="text-button chapter-export" onClick={() => exportMarkers(take)}><Flag size={13} /> {take.markers.length} chapter markers · Export</button>}</div></article>)}</div> : <div className="library-empty"><Folder size={46} strokeWidth={1} /><h2>Your story starts with a first take.</h2><p>Recordings you make on this device will appear here.</p><button className="button lime" onClick={() => setPage("studio")}>Open the studio <ArrowUpRight size={15} /></button></div>}</>}
        {page === "settings" && <><div className="page-heading"><div><div className="eyebrow">BUILD IT IN YOUR OWN IMAGE</div><h1>Your studio. <span>Your signature.</span></h1><p>Keep your name on the work you create.</p></div><span className="settings-saved"><Check size={15} /> {loaded ? "Saved on this device" : "Loading…"}</span></div><div className="settings-grid"><section className="settings-card"><h2><Settings2 size={19} /> Identity & studio</h2><p>You direct this app. Your creator credit appears in the studio.</p><label className="field-label" htmlFor="brand-name">STUDIO NAME</label><input id="brand-name" maxLength={35} value={prefs.brand} onChange={e => setPrefs({ ...prefs, brand: e.target.value })} /><label className="field-label" htmlFor="creator-name">CREATED & DIRECTED BY</label><input id="creator-name" maxLength={50} value={prefs.creator} onChange={e => setPrefs({ ...prefs, creator: e.target.value })} /><label className="field-label" htmlFor="my-name">YOUR DISPLAY NAME</label><input id="my-name" value={prefs.name} maxLength={40} disabled={!!session || recording} onChange={e => setPrefs({ ...prefs, name: e.target.value })} /></section><section className="settings-card"><h2><Volume2 size={19} /> Recording preferences</h2><label className="settings-toggle"><div><strong>I wear headphones</strong><p>Recommended. Your recording is then captured completely untouched (no echo cancelling) for the most natural sound. Leave off if you use speakers: echo cancelling then keeps the other person out of your recording.</p></div><input type="checkbox" disabled={recording} checked={prefs.headphones} onChange={e => setPrefs({ ...prefs, headphones: e.target.checked })} /></label><p className="muted-copy">Recordings never use noise suppression or automatic volume (they make voices sound muffled); the live call still does.</p><div className="settings-divider" /><h3>Downloads & recovery</h3><p>The app chooses a recording format your browser supports. Downloads are WebM, MP4/M4A or Ogg. Video sessions include a separate audio download.</p><p>Recording chunks save every few seconds. An interrupted file may be incomplete; download it before attempting a new take.</p></section><section className="settings-card team-card"><h2><Users size={19} /> Your team’s space</h2><p>Your studio is protected by your host access code. Guests join through a session invitation, enter a display name and agree to the recording notice.</p><p>Remote calls use direct connections where possible. A TURN relay can be configured for restricted networks. Test your guest connection before a full episode.</p><button className="button secondary" onClick={() => setModal("help")}>How guest recording works <ArrowUpRight size={15} /></button></section></div></>}
        <footer className="app-footer"><span>{prefs.brand} Studio <span className="footer-dot">·</span> A space for your voice.</span><span>Created & directed by {prefs.creator}</span></footer>
      </main>
    </div>
    {modal === "invite" && <Modal title="Make it a conversation" close={() => setModal(null)}>{modalNotice}<div className="modal-illustration"><Users size={32} /></div>{session ? <><p className="modal-copy">Send this link to your guest. They can join with their name; no account or email is required. Up to three guests can join you.</p><label className="field-label" htmlFor="invite-link">SESSION INVITATION</label><div className="copy-field"><input id="invite-link" readOnly value={`${invitationOrigin}/#room=${session.roomId}&invite=${session.invite || ""}`} onFocus={e => e.target.select()} /><button className="icon-button" onClick={() => void copyInvite()} aria-label="Copy invitation">{copied ? <Check size={18} /> : <Copy size={18} />}</button></div><button className="button lime full-width" onClick={() => void copyInvite()}>{copied ? <Check size={17} /> : <Link2 size={17} />}{copied ? "Invitation copied" : "Copy invitation"}</button>
      <p className="modal-copy">Optional, before the call: send guests the <strong>microphone check</strong> link so they can fix permission problems in advance:</p><div className="copy-field"><input readOnly value={`${invitationOrigin}/#check`} onFocus={e => e.target.select()} aria-label="Microphone check link" /><button className="icon-button" onClick={() => void copyText(`${invitationOrigin}/#check`)} aria-label="Copy microphone check link"><Copy size={18} /></button></div></> : <><p className="modal-copy">Create a room for this episode. Your teammates join with a link. When you record, each person's own microphone is recorded on their device and sent to this computer as a separate, full-quality file.</p>{!guestOrigin && ['localhost', '127.0.0.1'].includes(location.hostname) && <p className="access-error">Guest access is off. Restart using Start-Guest-Studio, then open this local studio again.</p>}{guestOrigin && <p className="modal-copy">Guest link ready. {relayConfigured ? 'A media relay is configured.' : 'Direct connection mode: test a short guest call. Restricted networks may require a TURN relay.'}</p>}<div className="invite-summary"><div><span>SESSION</span><strong>{title || "Untitled session"}</strong></div><div><span>FORMAT</span><strong>{mode === "video" ? "Video + audio" : "Audio only"}</strong></div></div><button className="button lime full-width" disabled={busy || (!guestOrigin && ["localhost", "127.0.0.1"].includes(location.hostname))} onClick={() => void createRemote()}>{busy ? <Loader2 className="spin" size={17} /> : <Plus size={17} />}Create remote session</button></>}<p className="modal-footnote"><ShieldCheck size={14} /> Only share this invitation with your intended guests. Invitations expire in 12 hours. Use headphones and keep the studio open.</p></Modal>}
    {modal === "join" && <Modal title="Join the conversation" close={() => { setModal(null); setInvitation(null); if (access === "guest" && !session) setAccess("signed-out"); }}>{modalNotice}
      {deviceEnv.inApp && <div className="problem-card"><p className="problem-title">This link is open inside {deviceEnv.inApp}, which usually can’t use your microphone.</p><ol className="problem-steps"><li>{deviceEnv.os === "iOS" ? "Tap the “…” or share button → “Open in Safari”." : "Tap the “⋮” menu → “Open in Chrome”."}</li><li>Or copy the link below and paste it into {deviceEnv.os === "iOS" ? "Safari" : "Chrome"}.</li></ol><div className="problem-actions"><button className="button lime" onClick={async () => setProblemCopied(await copyText(location.href))}>{problemCopied ? <Check size={15} /> : <Copy size={15} />}{problemCopied ? "Link copied" : "Copy invitation link"}</button></div></div>}
      {mediaProblem && !session && <ProblemCard problem={mediaProblem} onRetry={() => { setMediaProblem(null); void joinRemote(); }} onCopy={async () => setProblemCopied(await copyText(diagnosticText(deviceEnv, { Problem: `${mediaProblem.code} — ${mediaProblem.raw}` })))} copied={problemCopied} onHelp={setHelpOpen} />}
      <p className="modal-copy">When the host records, your microphone (and camera in video sessions) is recorded on this device at full quality and sent to the host's computer. Keep this tab open until your track has arrived.</p>{!invitation && <><label className="field-label" htmlFor="join-link">SESSION INVITATION LINK</label><input id="join-link" type="url" placeholder="Paste your studio session link" value={joinLink} onChange={e => setJoinLink(e.target.value)} /></>}<label className="field-label" htmlFor="guest-name">YOUR DISPLAY NAME</label><input id="guest-name" maxLength={40} value={prefs.name} onChange={e => setPrefs({ ...prefs, name: e.target.value })} /><label className="consent-check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} /><span>I understand that people in this session may record my audio and video, and I agree to join.</span></label><label className="consent-check"><input type="checkbox" checked={prefs.headphones} onChange={e => setPrefs({ ...prefs, headphones: e.target.checked })} /><span>I’m wearing headphones (best recording quality)</span></label><button className="button lime full-width" disabled={busy} onClick={() => void joinRemote()}>{busy ? <Loader2 className="spin" size={17} /> : <Users size={17} />}{joinStage === "permission" ? "Waiting for microphone permission…" : joinStage === "connecting" ? "Connecting…" : busy ? "Checking…" : "Join session"}</button>
      <button className="text-button check-toggle" onClick={() => setShowCheck(v => !v)}><Mic size={14} /> {showCheck ? "Hide microphone test" : "Test my microphone first"}</button>
      {showCheck && <DeviceCheck mode={mode} processing={true} compact />}
      {joinStage === "permission" && <p className="permission-hint" role="status">Your browser is asking to use your microphone{mode === "video" ? " and camera" : ""}. {isIOS ? "Tap Allow in the pop-up." : isPhone ? "Tap Allow in the pop-up." : "Look for the pop-up near the top-left of the window, next to the address bar, and click Allow."}</p>}
      <p className="modal-footnote">Wear headphones for a clearer conversation. {isPhone ? "Keep this page open with the screen on while recording." : "Use an up-to-date Chrome, Edge or Safari."} <button className="inline-link" onClick={() => setHelpOpen("guest-quick-start")}>Help for guests</button></p></Modal>}
    {modal === "help" && <Modal title="A little tour of your studio" close={() => setModal(null)}><ol className="tour-list"><li><span>01</span><div><strong>Set up your space</strong><p>Choose Video or Audio, name the episode and connect your camera and microphone. Check the input meter while speaking.</p></div></li><li><span>02</span><div><strong>Make room for company</strong><p>Choose Invite guests to create a room. Your guests open the invitation link and enter their name. Everyone sees a recording notice before joining.</p></div></li><li><span>03</span><div><strong>Record the conversation</strong><p>When the host records, every person's own microphone is recorded on their device and sent to the host as its own file, so internet hiccups don't reach the final audio. Mark chapters as you go; pause is available for solo takes. Keep this tab visible and your screen unlocked.</p></div></li><li><span>04</span><div><strong>Keep what you make</strong><p>Stop & save. In remote sessions, wait for every track to show as arrived. Each person's file, the mixed copy and a session.json with timing offsets are saved in the recordings folder on the host computer. There is no cloud backup.</p></div></li></ol><button className="button lime full-width" onClick={() => setModal(null)}>Let’s make a take <ArrowUpRight size={16} /></button></Modal>}
    {playback && <Modal title={playback.take.title} close={() => setPlayback(null)}><div className="playback">{playback.kind === "video" || playback.kind === "track-video" ? <video controls autoPlay playsInline src={playback.url} onError={() => report("This file may be incomplete or unsupported for playback. Download it and try a media player.")} /> : <div className="audio-playback"><AudioLines size={50} strokeWidth={1.2} /><audio controls autoPlay src={playback.url} onError={() => report("This file may be incomplete or unsupported for playback. Download it and try a media player.")} /></div>}</div><p className="modal-footnote">{clock(playback.take.duration)} · {trackLabel(playback.kind)} · {new Date(playback.take.created).toLocaleDateString()}</p><button className="button lime full-width" disabled={busy} onClick={() => void exportTake(playback.take, playback.kind)}><Download size={16} />Download {trackLabel(playback.kind).toLowerCase()}</button></Modal>}
    {confirmDelete && <Modal title="Delete this take?" close={() => setConfirmDelete(null)}><p className="modal-copy">“{confirmDelete.title}” will be removed from this browser. Download a copy first if you want to keep it.</p><div className="modal-actions"><button className="button secondary" onClick={() => setConfirmDelete(null)}>Keep take</button><button className="button danger" disabled={busy} onClick={() => void run(async () => { await deleteTake(confirmDelete.id); setConfirmDelete(null); await refreshTakes(); report("Take deleted from this device.", "info"); })}><Trash2 size={16} />Delete take</button></div></Modal>}
    {helpLayer}
  </div>;
}
