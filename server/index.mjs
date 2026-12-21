import { createStudioServer } from "./app.mjs";
const port = Number(process.env.PORT || 3000);
const server = createStudioServer({ accessKey: process.env.HOST_ACCESS_KEY, origin: process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL, guestOrigin: process.env.STUDIO_GUEST_ORIGIN, hostOrigin: process.env.STUDIO_HOST_ORIGIN, databasePath: process.env.DATABASE_PATH || "./data/studio.sqlite", recordingsDir: process.env.RECORDINGS_DIR || "./recordings", iceServers: process.env.RTC_ICE_SERVERS_JSON, turnKeyId: process.env.CLOUDFLARE_TURN_KEY_ID, turnApiToken: process.env.CLOUDFLARE_TURN_API_TOKEN, brand: process.env.STUDIO_NAME, creator: process.env.STUDIO_CREATOR, helpCustomDir: process.env.HELP_CUSTOM_DIR || undefined });
server.listen(port, process.env.LISTEN_HOST || "0.0.0.0", () => console.log(`Podcast studio listening on port ${port}`));
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close(() => process.exit(0)));
