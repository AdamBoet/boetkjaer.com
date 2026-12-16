import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { LAB_SESSION_COOKIE, readSessionToken } from "./lab-auth";
import { canOpen, isPageKey, menuFor, type PageKey, type SessionUser } from "./pages";
import { supabaseAdmin } from "./supabase-server";

// The logged-in user, checked against the database so that disabling a user
// or changing a password takes effect at once. Looked up once per request.
export const currentUser = cache(async (): Promise<SessionUser | null> => {
  const session = readSessionToken((await cookies()).get(LAB_SESSION_COOKIE)?.value);
  if (!session) return null;
  const { data, error } = await supabaseAdmin
    .from("app_users")
    .select("id, username, role, pages, disabled, session_version")
    .eq("id", session.userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || data.disabled || data.session_version !== session.version) return null;
  return {
    id: data.id,
    username: data.username ?? "",
    isAdmin: data.role === "admin",
    pages: (data.pages as string[]).filter(isPageKey),
  };
});

// For pages: sends anyone without access to a page they can open.
export async function requirePage(page: PageKey | "admin"): Promise<SessionUser> {
  const user = await currentUser();
  if (!user) redirect("/login");
  if (page === "admin" ? user.isAdmin : canOpen(user, page)) return user;
  redirect(homeFor(user));
}

export const homeFor = (user: SessionUser) => menuFor(user)[0]?.href ?? "/lab/no-access";

type Auth = { user: SessionUser; denied?: undefined } | { user?: undefined; denied: NextResponse };

// For API routes. Use as:
//   const { user, denied } = await authorize("mandarin"); if (denied) return denied;
// Economy, Weight and Habits hold Adam's own data, so their routes ask for
// "admin" on every change and the page key only for reading.
export async function authorize(page: PageKey | "admin"): Promise<Auth> {
  const user = await currentUser();
  if (!user) {
    return { denied: NextResponse.json({ error: "You're logged out. Log in again; this change was not saved." }, { status: 401 }) };
  }
  if (page === "admin" ? user.isAdmin : canOpen(user, page)) return { user };
  return { denied: NextResponse.json({ error: `This browser is logged in as "${user.username || "admin"}", who doesn't have access to this.` }, { status: 403 }) };
}
