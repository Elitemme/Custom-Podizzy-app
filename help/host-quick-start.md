---
title: Quick start for the host
category: Getting started
audience: host
summary: From a closed laptop to a finished recording, step by step.
keywords: host setup launcher first session steps
order: 2
---

## Once, before your first session

1. Install **Node.js 24** (nodejs.org) and **cloudflared** (Cloudflare's free tunnel tool). See [The launcher windows and the host code](#help/launchers).
2. Optional but recommended: install **ffmpeg** so you can make the final video. See [Final video and ffmpeg](#help/final-video).
3. Wear **wired headphones**. Tick **I wear headphones** in **Studio settings**.

## Every session

1. Double-click **Start-Guest-Studio-Windows.cmd** (or **Start-Guest-Studio-Mac.command**). Leave that black window open the whole time.
2. Open **http://localhost:3000** in Chrome or Edge and sign in with the **host code** shown in the window.
3. Choose **Audio** or **Video** and press **Enable microphone** (or **Enable camera & mic**). Check the level meter moves when you speak.
4. Click **Invite guests**, then **Create remote session**, then **Copy invitation**. Send the invitation to your guests (WhatsApp, email…). Optionally also send the **microphone check** link shown under it.
5. Wait until each guest appears. In **Guest status**, check **Live call: Connected** and **You hear them: Audio arriving**.
6. Clap once (it helps when editing), then press **Start recording**. Guests start recording automatically.
7. Press **Stop & save**. Wait until **Tracks on this computer** shows a tick for every line. Don't end the session before that.
8. The **Finished files** panel builds **final-mix.wav** by itself. In video sessions press **Make final video**.
9. Open the session folder (the path is shown in the panel) and use **final-mix.wav** / **final-video.mp4**.

> Tip: do a 20-second test recording first and listen to final-mix.wav before the real episode.
