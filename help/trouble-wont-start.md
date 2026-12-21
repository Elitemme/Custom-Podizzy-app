---
title: The studio won't start (launcher window)
category: Troubleshooting
audience: host
summary: Node.js, cloudflared, and the port being in use.
keywords: launcher wont start error node cloudflared port 3000 in use window closes
order: 59
---

- **"Install Node.js 24 LTS…"** or the window closes at once: install **Node.js 24** from nodejs.org, then start again.
- **cloudflared not found**: install cloudflared (Windows: the MSI from Cloudflare's downloads page; Mac: `brew install cloudflared`), or use **Start-Studio** for solo recording without guests.
- **"Port 3000 is already in use"**: an old studio window is still open. Close it (or press Ctrl+C in it), then reopen the launcher.
- **Mac says the file can't be opened**: right-click the file → Open, or open Terminal in the app folder and run `node scripts/start-guests.mjs`.
