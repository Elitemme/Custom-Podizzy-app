---
title: Echo, or the other person's voice in my recording
category: Troubleshooting
audience: everyone
summary: Why echo happens and how to remove it.
keywords: echo hear myself delayed voice bleed other person in my file
order: 51
---

**Cause:** sound from someone's **speakers** is picked up by their **microphone**, so the other person hears themselves back, and their voice also leaks into that recording.

Headphones aren't required. Without them, the studio does two things:
- Your recording uses the **same cleaned-up microphone as the call**, with the sound of your speakers removed.
- The final mix **turns down a microphone that is only picking up someone else**, so nobody is heard twice.

**If you still hear an echo:**
1. Check that nobody on speakers has **Record my microphone untouched** on in Studio settings.
2. If a message says the browser can't keep your speakers' sound out of your recording, use headphones, or an up-to-date Chrome, Edge or Safari.
3. **Two devices in the same room?** Use headphones on them, or mute one. Each device can only remove its own speakers' sound, so they pick each other up and can whistle.
4. Turn speaker volume down; keep the microphone away from speakers.
5. **Hear myself** must only be used with headphones.
6. For the cleanest sound when people talk over each other, wear headphones, wired if possible.

`final-mix.json` lists `bleedSeconds` for each person: how long their microphone was only hearing somebody else.
