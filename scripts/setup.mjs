import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
if (existsSync(".env")) { console.error("A local .env already exists. Keep it or edit it yourself; setup will not overwrite your access code."); process.exit(1); }
const code = randomBytes(32).toString("base64url");
writeFileSync(".env", `HOST_ACCESS_KEY=${code}\nPUBLIC_ORIGIN=http://localhost:3000\nPORT=3000\nNODE_ENV=development\nDATABASE_PATH=./data/studio.sqlite\n`, { mode: 0o600 });
console.log("Local setup complete. Open .env privately to view your host access code. Start with npm start.");
