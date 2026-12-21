---
title: Sync: how voices and video stay lined up
category: How it works
audience: everyone
summary: Why recordings can drift apart over an hour, and how the studio corrects it.
keywords: sync drift lip sync out of sync timing offset
order: 41
---

Every device's sound card runs at *almost* the same speed, but not exactly. A difference of 0.01% means about **0.4 seconds of drift per hour**: replies start to sound too early or too late.

The studio prevents this:
- Every second of each recording carries a **timing mark** (sample count plus clock time).
- When building the final mix, the studio measures **where each track starts** and **how fast each device really ran**, and stretches or squeezes each track by that tiny amount so all voices stay together from start to finish.
- The **final video** places each camera on the same timeline and converts it to a steady 30 frames per second, so lips match the voice.

The details for each person are saved in **final-mix.json** (offsetMs = when they started, driftPpm = how fast their device ran). If something sounds off, send that file with your report.

A clap at the start is still handy for checking by eye or ear.
