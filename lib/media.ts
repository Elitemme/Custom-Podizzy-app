// Camera/microphone access that works on as many devices as possible, and explains exactly what to fix when it doesn't.
// Key rules: the microphone is never blocked by the camera; strict constraints are relaxed step by step; and errors are
// classified (site permission vs operating-system permission vs prompt dismissed vs device busy vs in-app browser…).

export type OS = "iOS" | "Android" | "Windows" | "macOS" | "ChromeOS" | "Linux" | "Other";
export type Browser = "Safari" | "Chrome" | "Edge" | "Firefox" | "Samsung Internet" | "Opera" | "Other";
export type Environment = {
  os: OS; browser: Browser; inApp: string | null; secure: boolean; mediaDevices: boolean; mediaRecorder: boolean;
  recorderAudio: string | null; ua: string; origin: string;
};
type Nav = { userAgent: string; platform?: string; maxTouchPoints?: number; mediaDevices?: { getUserMedia?: unknown } };

export function detectEnvironment(nav: Nav = navigator, win: { isSecureContext?: boolean; location?: { origin: string }; MediaRecorder?: { isTypeSupported?: (t: string) => boolean } } = window as never): Environment {
  const ua = nav.userAgent || "";
  const iPadOS = nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1;
  const os: OS = /iPhone|iPad|iPod/i.test(ua) || iPadOS ? "iOS" : /Android/i.test(ua) ? "Android" : /CrOS/.test(ua) ? "ChromeOS" : /Windows/i.test(ua) ? "Windows" : /Mac OS X|Macintosh/i.test(ua) ? "macOS" : /Linux/i.test(ua) ? "Linux" : "Other";
  const browser: Browser = /SamsungBrowser/i.test(ua) ? "Samsung Internet" : /Edg(e|A|iOS)?\//.test(ua) ? "Edge" : /OPR\/|OPiOS/.test(ua) ? "Opera" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Other";
  const apps: [RegExp, string][] = [[/Instagram/i, "Instagram"], [/FBAN\/Messenger|MessengerForiOS|FB_IAB\/MESSENGER/i, "Messenger"], [/FBAN|FBAV|FB_IAB/i, "Facebook"], [/LinkedInApp/i, "LinkedIn"], [/Snapchat/i, "Snapchat"], [/musical_ly|BytedanceWebview|TikTok/i, "TikTok"], [/Twitter|TwitterAndroid/i, "X (Twitter)"], [/\bLine\//i, "LINE"], [/MicroMessenger/i, "WeChat"], [/GSA\//, "the Google app"]];
  let inApp = apps.find(([re]) => re.test(ua))?.[1] ?? null;
  // An iPhone page without the "Safari/" token (and not Chrome/Firefox/Edge for iOS) is an app's built-in web view.
  if (!inApp && os === "iOS" && !/Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua)) inApp = "another app";
  if (!inApp && os === "Android" && /; wv\)/.test(ua)) inApp = "another app";
  const MR = win.MediaRecorder;
  const recorderAudio = MR?.isTypeSupported ? ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"].find(t => { try { return MR.isTypeSupported!(t); } catch { return false; } }) ?? null : null;
  return { os, browser, inApp, secure: !!win.isSecureContext, mediaDevices: typeof nav.mediaDevices?.getUserMedia === "function", mediaRecorder: !!MR, recorderAudio, ua, origin: win.location?.origin ?? "" };
}

export type MediaKind = "microphone" | "camera";
export type Problem = { code: "insecure" | "unsupported" | "in-app" | "os-blocked" | "dismissed" | "site-blocked" | "in-use" | "not-found" | "unknown"; kind: MediaKind; title: string; steps: string[]; raw: string };

const browserApp = (env: Environment) => env.browser === "Other" ? "your browser" : env.browser;
function siteSteps(env: Environment, kind: MediaKind): string[] {
  const Kind = kind === "microphone" ? "Microphone" : "Camera";
  if (env.os === "iOS") {
    const app = env.browser === "Safari" || env.browser === "Other" ? "Safari" : env.browser;
    return [
      app === "Safari" ? `In Safari, tap the “aA” (or page-settings) button in the address bar → Website Settings → set ${Kind} to “Allow” (or “Ask”).` : `Open the iPhone Settings app → Apps → ${app} → turn ${Kind} on.`,
      `Open the iPhone Settings app → Apps → Safari → ${Kind} → choose “Ask” or “Allow” (not “Deny”).`,
      `If Screen Time is on: Settings → Screen Time → Content & Privacy Restrictions → ${Kind} → Allow Changes.`,
      "Come back to this page and tap the button again. Each new studio link counts as a new website, so you may be asked again.",
    ];
  }
  if (env.os === "Android") return [
    `Tap the icon to the left of the web address → Permissions (or Site settings) → ${Kind} → Allow.`,
    `Open Android Settings → Apps → ${browserApp(env)} → Permissions → ${Kind} → “Allow only while using the app”.`,
    "Come back and tap the button again.",
  ];
  if (env.browser === "Safari") return [`In the menu bar: Safari → Settings → Websites → ${Kind} → set this website to “Allow”.`, "Reload this page and try again."];
  if (env.browser === "Firefox") return [`Click the ${kind} icon (or padlock) at the left of the address bar → clear the “Blocked” ${kind} permission.`, "Reload this page and try again."];
  return [`Click the icon at the left of the address bar (padlock or “tune” icon) → ${Kind} → Allow. Or open Site settings and set ${Kind} to Allow.`, "Reload this page and try again."];
}
function osSteps(env: Environment, kind: MediaKind): string[] {
  const Kind = kind === "microphone" ? "Microphone" : "Camera", b = browserApp(env);
  if (env.os === "Windows") return [
    `Open Start → Settings → Privacy & security → ${Kind}.`,
    `Turn ON “${Kind} access”, “Let apps access your ${kind}” and “Let desktop apps access your ${kind}”.`,
    `Fully close ${b} (all windows) and open the invitation again.`,
  ];
  if (env.os === "macOS") return [
    `Open the Apple menu → System Settings → Privacy & Security → ${Kind}.`,
    `Turn ON the switch for ${b}. (If ${b} is not listed, it hasn’t asked yet; try again here first.)`,
    `Quit ${b} completely (Cmd+Q) and open the invitation again.`,
  ];
  if (env.os === "iOS" || env.os === "Android") return siteSteps(env, kind);
  return [`Check your computer’s privacy settings allow ${b} to use the ${kind}, then restart ${b}.`];
}

/** Turns a getUserMedia failure into a specific cause and step-by-step fix for this device. */
export function classifyMediaError(error: unknown, kind: MediaKind, env: Environment): Problem {
  const name = (error as { name?: string })?.name || "", message = (error as { message?: string })?.message || String(error ?? "");
  const raw = `${name || "Error"}: ${message}`.slice(0, 300), thing = kind === "microphone" ? "microphone" : "camera";
  if (env.inApp) return { code: "in-app", kind, raw, title: `This link is open inside ${env.inApp}, which can’t use your ${thing}.`, steps: env.os === "iOS"
    ? ["Tap the “…” or share button in this screen → “Open in Safari” (or “Open in browser”).", "Or copy the invitation link, open Safari, paste it into the address bar and go."]
    : ["Tap the “⋮” menu in this screen → “Open in Chrome” (or “Open in browser”).", "Or copy the invitation link and paste it into Chrome."] };
  if (!env.secure) return { code: "insecure", kind, raw, title: `This page isn’t on a secure (https) address, so the ${thing} is disabled.`, steps: ["Open the exact invitation link your host sent (it starts with https://).", "Don’t open it from a preview or a copied address that starts with http://."] };
  if (!env.mediaDevices) return { code: "unsupported", kind, raw, title: `This browser can’t use the ${thing} here.`, steps: env.os === "iOS" ? ["Open the invitation in Safari (update iOS if it’s very old)."] : ["Open the invitation in an up-to-date Chrome, Edge, Firefox or Safari."] };
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
    if (/system/i.test(message)) return { code: "os-blocked", kind, raw, title: `Your ${env.os === "Other" ? "device" : env.os} settings are blocking ${browserApp(env)} from using the ${thing}. Your browser’s own setting may say “Allow”, but the system setting overrides it.`, steps: osSteps(env, kind) };
    if (/dismiss/i.test(message)) return { code: "dismissed", kind, raw, title: `The ${thing} permission pop-up was closed before you chose “Allow”.`, steps: ["Press the button again and choose “Allow” in the pop-up near the address bar.", "If no pop-up appears, your browser has started blocking it automatically:", ...siteSteps(env, kind)] };
    const both = env.os === "macOS" || env.os === "Windows";
    return { code: "site-blocked", kind, raw, title: both ? `The ${thing} is blocked, either for this website or for ${browserApp(env)} in your ${env.os} settings.` : `The ${thing} is blocked for this website.`, steps: both ? [...siteSteps(env, kind), `If it already says Allow there, it’s your ${env.os} setting:`, ...osSteps(env, kind)] : siteSteps(env, kind) };
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return { code: "in-use", kind, raw, title: `Your ${thing} is busy or couldn’t start.`, steps: [
    `Close other apps that might be using it (Zoom, Teams, FaceTime, Discord, WhatsApp calls, or this studio open in another tab or browser).`,
    ...(env.os === "Windows" ? [`Check Start → Settings → Privacy & security → ${kind === "microphone" ? "Microphone" : "Camera"} allows desktop apps.`] : []),
    `Unplug and reconnect a USB/Bluetooth ${thing} if you use one, then try again.` ] };
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") return { code: "not-found", kind, raw, title: `No ${thing} was found.`, steps: [
    `Connect a ${thing} (or headset) and make sure it’s switched on.`,
    env.os === "Windows" ? `Check Start → Settings → System → Sound (or Bluetooth & devices) shows it and it isn’t disabled.` : env.os === "macOS" ? "Check System Settings → Sound → Input shows it." : "Check it works in another app.",
    "Then try again." ] };
  return { code: "unknown", kind, raw, title: `The ${thing} couldn’t start (${name || "unknown error"}).`, steps: ["Reload the page and try again.", "Try an up-to-date Chrome, Edge or Safari.", "Use “Copy details” and send them to your host."] };
}

export class MediaAccessError extends Error { constructor(public problem: Problem) { super(problem.title); this.name = "MediaAccessError"; } }

export type Processing = boolean | { echo: boolean; noise: boolean; gain: boolean };
export type AcquireOptions = { mode: "audio" | "video"; micId?: string; cameraId?: string; processing: Processing; resolution: number };
export type Acquired = { stream: MediaStream; cameraProblem: Problem | null; attempts: string[] };
type GUM = (c: MediaStreamConstraints) => Promise<MediaStream>;

/** Gets the microphone (required) and camera (optional in video mode), relaxing constraints and never letting a camera failure block the mic. */
export async function acquireMedia(options: AcquireOptions, env: Environment = detectEnvironment(), gum: GUM = c => navigator.mediaDevices.getUserMedia(c), makeStream: (tracks: MediaStreamTrack[]) => MediaStream = t => new MediaStream(t)): Promise<Acquired> {
  const attempts: string[] = [];
  if (env.inApp || !env.secure || !env.mediaDevices) throw new MediaAccessError(classifyMediaError(new Error("blocked before asking"), "microphone", env));
  const p = typeof options.processing === "boolean" ? { echo: options.processing, noise: options.processing, gain: options.processing } : options.processing;
  const processing = { echoCancellation: p.echo, noiseSuppression: p.noise, autoGainControl: p.gain };
  const audioTries: MediaTrackConstraints[] = [
    ...(options.micId ? [{ deviceId: { exact: options.micId }, ...processing }] : []), processing, {} ];
  const videoTries: MediaTrackConstraints[] = [
    ...(options.cameraId ? [{ deviceId: { exact: options.cameraId }, width: { ideal: options.resolution === 1080 ? 1920 : 1280 }, height: { ideal: options.resolution }, frameRate: { ideal: 25, max: 30 } }] : []),
    { facingMode: "user", width: { ideal: options.resolution === 1080 ? 1920 : 1280 }, height: { ideal: options.resolution }, frameRate: { ideal: 25, max: 30 } }, {} ];
  const isPermission = (e: unknown) => ["NotAllowedError", "PermissionDeniedError", "SecurityError"].includes((e as { name?: string })?.name ?? "");

  // 1. Normal case: one prompt for both.
  if (options.mode === "video") {
    try { const both = await gum({ audio: audioTries[0], video: videoTries[0] }); attempts.push("camera+mic: ok"); return { stream: both, cameraProblem: null, attempts }; }
    catch (error) { attempts.push(`camera+mic: ${(error as Error)?.name}`); }
  }
  // 2. Microphone on its own, relaxing constraints for anything other than a permission refusal.
  let mic: MediaStream | null = null, micError: unknown = null;
  for (const audio of audioTries) {
    try { mic = await gum({ audio }); attempts.push(`mic ${JSON.stringify(audio).slice(0, 40)}: ok`); break; }
    catch (error) { micError = error; attempts.push(`mic ${JSON.stringify(audio).slice(0, 40)}: ${(error as Error)?.name}`); if (isPermission(error)) break; }
  }
  if (!mic) throw new MediaAccessError(classifyMediaError(micError, "microphone", env));
  if (options.mode !== "video") return { stream: mic, cameraProblem: null, attempts };
  // 3. Camera separately; if it fails, continue with the microphone only.
  let cameraError: unknown = null;
  for (const video of videoTries) {
    try { const cam = await gum({ video }); attempts.push("camera: ok"); return { stream: makeStream([...mic.getTracks(), ...cam.getTracks()]), cameraProblem: null, attempts }; }
    catch (error) { cameraError = error; attempts.push(`camera: ${(error as Error)?.name}`); if (isPermission(error)) break; }
  }
  return { stream: mic, cameraProblem: classifyMediaError(cameraError, "camera", env), attempts };
}

export type RecordingMic = { stream: MediaStream; separate: boolean; echoRisk: boolean };
/**
 * The microphone for the recording: a separate capture without noise suppression or automatic volume, so the voice stays natural.
 * Without headphones it must cancel echo. A plain `echoCancellation: true` is only a wish, and Chrome drops it when the other
 * processing is off, so it is required ("exact") and then checked. If the browser can't do it, the live call's microphone
 * (which does cancel echo) is recorded instead. echoRisk: nothing available cancels echo.
 */
export async function acquireRecordingMic(live: MediaStreamTrack, options: { headphones: boolean; separate: boolean }, gum: GUM = c => navigator.mediaDevices.getUserMedia(c), makeStream: (tracks: MediaStreamTrack[]) => MediaStream = t => new MediaStream(t)): Promise<RecordingMic> {
  const cancels = (track?: MediaStreamTrack) => track?.getSettings().echoCancellation !== false;
  if (options.separate) try {
    const deviceId = live.getSettings().deviceId;
    const raw = await gum({ audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), echoCancellation: options.headphones ? false : { exact: true }, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 1 } } });
    if (options.headphones || cancels(raw.getAudioTracks()[0])) return { stream: raw, separate: true, echoRisk: false };
    raw.getTracks().forEach(t => t.stop());
  } catch { /* Use the live call's microphone. */ }
  return { stream: makeStream([live]), separate: false, echoRisk: !options.headphones && !cancels(live) };
}

export async function permissionState(name: MediaKind): Promise<"granted" | "denied" | "prompt" | "unknown"> {
  try { const status = await navigator.permissions?.query({ name: name as PermissionName }); return (status?.state as "granted" | "denied" | "prompt") ?? "unknown"; } catch { return "unknown"; }
}

/** Plain-text summary a guest can copy and send to the host. Contains no secrets (no invite token). */
export function diagnosticText(env: Environment, extra: Record<string, unknown> = {}) {
  const lines = [`Custom Podcast Studio device check · ${new Date().toISOString()}`, `Device: ${env.os} · ${env.browser}${env.inApp ? ` (inside ${env.inApp})` : ""}`, `Secure page: ${env.secure ? "yes" : "NO"} · Camera/mic API: ${env.mediaDevices ? "yes" : "NO"} · Recorder: ${env.mediaRecorder ? env.recorderAudio || "yes (format unknown)" : "NO"}`];
  for (const [k, v] of Object.entries(extra)) lines.push(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  lines.push(`Browser: ${env.ua}`);
  return lines.join("\n");
}
