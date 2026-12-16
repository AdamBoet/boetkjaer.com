import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { homeFor } from "@/lib/auth";
import { checkPassword, createSessionToken, decryptPassword, encryptPassword, hashPassword, hmac, sessionCookieOptions, LAB_SESSION_COOKIE } from "@/lib/lab-auth";
import { isPageKey } from "@/lib/pages";
import { supabaseAdmin } from "@/lib/supabase-server";

const WINDOW_MIN = 15;
const MAX_FAILURES = 10;
const COLUMNS = "id, username, password_hash, password_enc, role, pages, disabled, session_version";

const same = (a: string, b: string) => timingSafeEqual(Buffer.from(hmac(a)), Buffer.from(hmac(b)));

// Adam's row starts without a username or password. Until it has them, the
// LAB_AUTH_USER / LAB_AUTH_PASSWORD login works and, on the live site, is
// stored as a hash the first time it is used.
async function firstAdminLogin(username: string, password: string) {
  const envUser = process.env.LAB_AUTH_USER;
  const envPassword = process.env.LAB_AUTH_PASSWORD;
  if (!envUser || !envPassword || !same(username, envUser) || !same(password, envPassword)) return null;
  const { data: admin } = await supabaseAdmin.from("app_users").select(COLUMNS).eq("role", "admin").is("password_hash", null).maybeSingle();
  // AWS_REGION only exists on Vercel itself; .env.local also sets VERCEL_ENV.
  if (admin && process.env.VERCEL_ENV === "production" && process.env.AWS_REGION) {
    const { error } = await supabaseAdmin
      .from("app_users")
      .update({ username: envUser, password_hash: await hashPassword(password) })
      .eq("id", admin.id);
    if (error) throw new Error(error.message);
  }
  return admin;
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const username = typeof body?.username === "string" ? body.username.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!username || !password || password.length > 200) return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });

  const ipHash = hmac(`ip:${req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local"}`);
  const since = new Date(Date.now() - WINDOW_MIN * 60_000).toISOString();
  const { count } = await supabaseAdmin.from("login_failures").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash).gte("at", since);
  if ((count ?? 0) >= MAX_FAILURES) {
    return NextResponse.json({ error: `Too many attempts. Try again in ${WINDOW_MIN} minutes.` }, { status: 429 });
  }

  const { data: users, error } = await supabaseAdmin.from("app_users").select(COLUMNS).not("password_hash", "is", null);
  if (error) return NextResponse.json({ error: "Login is unavailable right now" }, { status: 500 });
  const found = users.find((u) => u.username?.toLowerCase() === username.toLowerCase());
  const valid = found ? await checkPassword(password, found.password_hash!) : false;
  const user = found ? (valid && !found.disabled ? found : null) : await firstAdminLogin(username, password);

  if (!user) {
    await supabaseAdmin.from("login_failures").insert({ ip_hash: ipHash });
    await supabaseAdmin.from("login_failures").delete().lt("at", new Date(Date.now() - 86_400_000).toISOString());
    return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
  }

  const storeCopy = user.role !== "admin" && decryptPassword(user.password_enc) !== password;
  await supabaseAdmin
    .from("app_users")
    .update({ last_login_at: new Date().toISOString(), ...(storeCopy ? { password_enc: encryptPassword(password) } : {}) })
    .eq("id", user.id);
  const home = homeFor({
    id: user.id,
    username: user.username ?? username,
    isAdmin: user.role === "admin",
    pages: (user.pages as string[]).filter(isPageKey),
  });
  const res = NextResponse.json({ ok: true, home, userId: user.id });
  res.cookies.set(LAB_SESSION_COOKIE, createSessionToken(user.id, user.session_version), sessionCookieOptions());
  return res;
}
