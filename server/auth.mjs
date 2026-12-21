import { createHash, createHmac, timingSafeEqual } from "node:crypto";
const digest = value => createHash("sha256").update(value).digest();
export function createHostAuth(accessKey, secure = true) {
  if (typeof accessKey !== "string" || accessKey.length < 32 || /replace|example|changeme/i.test(accessKey)) throw new Error("Set HOST_ACCESS_KEY to a unique random code of at least 32 characters before starting the studio.");
  const signingKey = digest(accessKey), cookieName = "podcast_host";
  const sign = value => createHmac("sha256", signingKey).update(value).digest("base64url");
  const cookie = (value, age) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? "; Secure" : ""}`;
  return {
    verifyCode(value) { return typeof value === "string" && value.length <= 512 && timingSafeEqual(digest(value), signingKey); },
    signInCookie() { const payload = Buffer.from(JSON.stringify({ user: "studio-owner", expires: Date.now() + 43200000 })).toString("base64url"); return cookie(`${payload}.${sign(payload)}`, 43200); },
    signOutCookie() { return cookie("", 0); },
    identity(headers) {
      const raw = (headers.get("Cookie") || "").split(";").map(s => s.trim()).find(s => s.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
      if (!raw || raw.length > 1500) return null;
      const [payload, signature, extra] = raw.split("."); if (!payload || !signature || extra) return null;
      const expected = Buffer.from(sign(payload)), received = Buffer.from(signature); if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;
      try { const value = JSON.parse(Buffer.from(payload, "base64url").toString()); return value.user === "studio-owner" && value.expires > Date.now() ? value.user : null; } catch { return null; }
    },
  };
}
