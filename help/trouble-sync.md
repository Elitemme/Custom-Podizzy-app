---
title: Out of sync (voices or lips)
category: Troubleshooting
audience: everyone
summary: What to check when replies or lips don't line up.
keywords: out of sync drift lips delay lag
order: 54
---

1. Make sure you're using **final-mix.wav** / **final-video.mp4**, which are drift-corrected. The live call copies (backup-call files) are not.
2. Rebuild the final mix (**Finished files** → **Rebuild**) after every track has arrived.
3. In an editor, use the **for-editing** files ([Prepare for editing](#help/prepare-for-editing)); raw browser video files have a variable frame rate that some editors handle badly.
4. Still off? Send a **report** with: which file, at what minute, and how much (roughly). Attach **final-mix.json** from the session folder: it shows each person's measured start and drift.

Small offsets of a few hundredths of a second are normal and not noticeable.
