---
title: The launcher windows and the host code
category: The studio, part by part
audience: host
summary: The double-click files that start the studio, what the black window shows, and when to use which.
keywords: launcher start guest studio cmd command host code window cloudflared node
order: 21
---

The app folder contains these double-click files:

| File | What it does |
|---|---|
| Start-Guest-Studio (Windows/Mac) | Starts the studio **with guest access** (creates the temporary guest address). Use this for remote sessions. |
| Start-Studio (Windows/Mac) | Starts the studio **for solo recording** only (no guest link). |
| Prepare-For-Editing (Windows/Mac) | Optional: converts the newest session into editor-friendly files ([details](#help/prepare-for-editing)). |

The black window shows:
- The **host code**: type it when signing in. It's stored in the private **.env** file in the app folder. Never share it.
- The **recordings folder** path.
- The **guest address** (for your information; always send the full invitation from the app).

**Keep the window open** for the whole session. Closing it stops the studio, and guests are disconnected. The guest address **changes every time** you start it, so create a new invitation after a restart.

Requirements: **Node.js 24** and **cloudflared** must be installed. If the window closes immediately or shows an error, see [The studio won't start](#help/trouble-wont-start).
