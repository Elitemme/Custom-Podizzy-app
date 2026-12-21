import { parentPort, workerData } from "node:worker_threads";
import { mixTracks } from "./mixer.mjs";

// Runs the final mix off the main thread so the studio server stays responsive.
try {
  let last = 0;
  const result = mixTracks({ ...workerData, onProgress: p => { if (p - last >= 0.01 || p === 1) { last = p; parentPort.postMessage({ progress: p }); } } });
  parentPort.postMessage({ done: result });
} catch (error) { parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
