import { createHash, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";

const digest = (s: string) => createHash("sha256").update(s).digest();

// Vercel sends `Authorization: Bearer $CRON_SECRET` with its cron requests.
export function isCronRequest(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`));
}

export const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });
