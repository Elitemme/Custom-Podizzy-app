---
title: How recording works (and why it sounds better than a call)
category: How it works
audience: everyone
summary: Per-person recording, uncompressed voice, and how the final mix is built.
keywords: how recording works quality wav uncompressed final mix
order: 40
---

## The problem with recording a call
Internet calls squeeze audio to keep it flowing. When the connection struggles, the sound gets thin, robotic or cuts out. Recording the call records all of that.

## What this studio does instead
1. When the host presses record, **every person's device records their own microphone**, uncompressed (WAV, 48 kHz), with **no noise suppression or automatic volume** (those cause the muffled, "underwater" sound).
2. Each second of audio is saved on the device and sent to the host's computer, in order, with automatic retries if the internet drops.
3. The studio also records **timing marks** so it knows exactly when each second was captured.
4. After the session, the host's computer builds **final-mix.wav**:
   - lines everyone up using the timing marks, including the tiny speed differences between devices ([sync explained](#help/sync-explained));
   - removes low rumble, evens out loud and quiet voices, and gently reduces background noise between sentences;
   - makes sure nothing clips (no crackling).

The live call still uses echo and noise processing so the conversation is comfortable. It just isn't what you publish.
