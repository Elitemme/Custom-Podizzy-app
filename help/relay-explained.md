---
title: Direct call vs studio relay
category: How it works
audience: everyone
summary: Why the live call sometimes goes through the host's studio, and what that means.
keywords: relay direct call turn network connected via studio relay delay
order: 42
---

The live call first tries to connect **directly** between browsers (fastest). Between two home or mobile networks in different countries, that often isn't possible.

When it isn't, the audio automatically goes **through the host's studio**, over the same link the guest used to join. You'll see **Connected via studio relay**. It switches back to direct by itself if that starts working.

What changes with the relay:
- A slightly longer delay (usually well under a second).
- The live sound is lower quality. **This doesn't affect the recordings**, which are made separately on each device.
- Video isn't sent over the relay; each person's own camera recording is still saved.

Optional: a Cloudflare TURN relay can make direct calls work more often (see the README). It needs a Cloudflare account.
