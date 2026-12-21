---
title: Host code doesn't work
category: Troubleshooting
audience: host
summary: Where the host code comes from and why it can change.
keywords: host code wrong sign in rejected env
order: 60
---

- Copy the code **exactly** from the launcher window (it's long; copying is safer than typing).
- Each app folder has its own code (in its **.env** file). A **new version folder creates a new code** unless you copied your old .env.
- Host sign-in only works at **http://localhost:3000** on the host computer, not through the guest link.
- After several wrong attempts you have to wait five minutes.
