import { createCipheriv, createDecipheriv, createHmac, randomBytes, scrypt, timingSafeEqual } from "crypto";

export const LAB_SESSION_COOKIE = "lab_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

// Cookie: "<user id>.<session version>.<expires>.<signature>". The signature
// only proves the login happened; whether the user is still allowed in is
// checked against the database in lib/auth.ts.
export interface SessionToken {
  userId: number;
  version: number;
  expires: number;
}

function sign(payload: string) {
  return createHmac("sha256", process.env.LAB_SESSION_SECRET!).update(payload).digest("hex");
}

export function createSessionToken(userId: number, version: number) {
  const payload = `${userId}.${version}.${Date.now() + SESSION_TTL_MS}`;
  return `${payload}.${sign(payload)}`;
}

export function readSessionToken(token: string | undefined | null): SessionToken | null {
  const parts = token?.split(".") ?? [];
  // Cookies from before there were users ("<expires>.<signature>") are Adam's.
  // Accepted so going live doesn't log Adam out; they run out within 7 days.
  if (parts.length === 2) {
    const sig = Buffer.from(parts[1]);
    const expected = Buffer.from(sign(parts[0]));
    if (sig.length !== expected.length || !timingSafeEqual(sig, expected) || !(Number(parts[0]) > Date.now())) return null;
    return { userId: 1, version: 1, expires: Number(parts[0]) };
  }
  if (parts.length !== 4) return null;
  const sig = Buffer.from(parts[3]);
  const expected = Buffer.from(sign(parts.slice(0, 3).join(".")));
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
  const [userId, version, expires] = parts.slice(0, 3).map(Number);
  return expires > Date.now() ? { userId, version, expires } : null;
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  };
}

// Renewed once a day while the site is in use, so a login never expires in
// the middle of regular use.
export const sessionNeedsRenewal = (s: SessionToken) => s.expires - Date.now() < SESSION_TTL_MS - 1000 * 60 * 60 * 24;

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFC"), salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, key) => (e ? reject(e) : resolve(key)))
  );

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await derive(password, salt)).toString("hex")}`;
}

export async function checkPassword(password: string, stored: string) {
  const [salt, key] = stored.split(":").map((s) => Buffer.from(s, "hex"));
  const actual = await derive(password, salt);
  return actual.length === key.length && timingSafeEqual(actual, key);
}

export const hmac = sign;

// A readable copy of a user's password, so the admin can look it up. The key
// is on the server only, so the database alone doesn't give the passwords away.
// Logging in still checks the hash.
const passwordKey = () => createHmac("sha256", process.env.LAB_SESSION_SECRET!).update("password-encryption-key").digest();

export function encryptPassword(password: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", passwordKey(), iv);
  const body = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((b) => b.toString("hex")).join(":");
}

export function decryptPassword(stored: string | null): string | null {
  if (!stored) return null;
  try {
    const [iv, tag, body] = stored.split(":").map((s) => Buffer.from(s, "hex"));
    const decipher = createDecipheriv("aes-256-gcm", passwordKey(), iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch {
    return null; // encrypted with another secret
  }
}
