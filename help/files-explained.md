---
title: Which file should I use? (the session folder)
category: Files and recordings
audience: host
summary: Every file in a session folder explained, and which ones to publish.
keywords: files folder final mix wav video backup voice timing session json
order: 30
---

Each recording creates a folder like **recordings/2026-11-06T…-My-episode-1a2b3c4d/**.

| File | What it is | Use it? |
|---|---|---|
| **final-mix.wav** | Everyone's voice, lined up, balanced, protected from clipping | **Yes: publish this** |
| **final-video.mp4** | Everyone's camera side by side, synced to final-mix.wav | **Yes: publish this** |
| host-Name-xxxxxx-voice.wav, guest-Name-xxxxxx-voice.wav | Each person's untouched full-quality voice | For detailed editing |
| …-video.webm (or .mp4) | Each person's own camera | For detailed editing |
| host-/guest-Name-xxxxxx.webm (or .m4a) | Compressed copy of each voice | Backup |
| backup-call-audio / backup-call-video | Recording of the live call as the host heard it | **Emergency only** (lower quality) |
| final-mix.json, final-video.json, session.json, *.timing | Timing and details the studio uses | Leave them; useful for support |

**Don't publish backup-call files**: they come from the internet call and sound thinner. That was the cause of the "muffled" recordings in older versions.
