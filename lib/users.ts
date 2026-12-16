import { supabaseAdmin } from "./supabase-server";
import { isPageKey, type PageKey } from "./pages";

export interface ManagedUser {
  id: number;
  username: string | null;
  role: "admin" | "user";
  pages: PageKey[];
  disabled: boolean;
  last_login_at: string | null;
}

// Never includes password_hash.
export const USER_COLUMNS = "id, username, role, pages, disabled, last_login_at";

export async function listUsers(): Promise<ManagedUser[]> {
  const { data, error } = await supabaseAdmin.from("app_users").select(USER_COLUMNS).order("id");
  if (error) throw new Error(error.message);
  return data as ManagedUser[];
}

export const MIN_PASSWORD = 8;

export const validPassword = (p: unknown): p is string => typeof p === "string" && p.length >= MIN_PASSWORD && p.length <= 200;
export const validPages = (p: unknown): p is PageKey[] => Array.isArray(p) && p.every(isPageKey);
export const PASSWORD_RULE = `The password must be at least ${MIN_PASSWORD} characters`;

export const userError = (e: { code?: string; message: string }) =>
  e.code === "23505" ? "That username is already taken" : e.message;
