import { NextRequest, NextResponse } from "next/server";
import { verifySessionToken, sessionNeedsRenewal, createSessionToken, sessionCookieOptions, LAB_SESSION_COOKIE } from "@/lib/lab-auth";

export function proxy(req: NextRequest) {
  const token = req.cookies.get(LAB_SESSION_COOKIE)?.value;

  if (verifySessionToken(token)) {
    const res = NextResponse.next();
    if (sessionNeedsRenewal(token)) res.cookies.set(LAB_SESSION_COOKIE, createSessionToken(), sessionCookieOptions());
    return res;
  }

  // A redirect would look like success to fetch(), so a grade sent after the
  // login expired would be lost without an error. API calls get a 401.
  if (req.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "You're logged out. Log in again; this change was not saved." }, { status: 401 });
  }
  return NextResponse.redirect(new URL("/login", req.url));
}

// Not listed: lab-login, lab-logout, and the routes guarded by a secret
// (habit-tick, pipeline-trigger, pipeline-watchdog, stats/recompute).
export const config = {
  matcher: [
    "/lab/:path*",
    "/api/economy/:path*",
    "/api/songs/:path*",
    "/api/health/:path*",
    "/api/habits/:path*",
    "/api/settings/:path*",
    "/api/grade-card",
    "/api/review-log",
    "/api/review-log-sync",
    "/api/anki-sync",
    "/api/hsk3-sync",
    "/api/hsk3-toggle-known",
    "/api/words-phrases-sync",
    "/api/hanzi-settings",
    "/api/session-order",
    "/api/stats",
    "/api/upload-media",
    "/api/upload-screenshot",
    "/api/push-subscribe",
    "/api/word-lookup",
  ],
};
