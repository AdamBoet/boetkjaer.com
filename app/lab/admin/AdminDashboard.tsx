"use client";

import { useState, type FormEvent } from "react";
import { LAB_PAGES, type PageKey } from "@/lib/pages";
import type { ManagedUser } from "@/lib/users";

const card = "rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm dark:shadow-none p-5";
const input =
  "h-9 w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm outline-none focus:border-zinc-400 dark:focus:border-zinc-500";
const button =
  "h-9 rounded-lg border border-zinc-200 dark:border-zinc-700 px-3 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-50";
const primary =
  "h-9 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-4 text-sm font-medium text-white dark:text-zinc-900 hover:opacity-90 transition-opacity disabled:opacity-50";

async function send(url: string, method: string, body: unknown): Promise<ManagedUser> {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error ?? "Something went wrong");
  return json.user;
}

function PagePicker({ pages, onChange, disabled }: { pages: PageKey[]; onChange: (p: PageKey[]) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      {LAB_PAGES.map(({ key, label }) => {
        return (
          <label key={key} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={pages.includes(key)}
              disabled={disabled}
              onChange={(e) => onChange(e.target.checked ? [...pages, key] : pages.filter((p) => p !== key))}
            />
            {label}
          </label>
        );
      })}
    </div>
  );
}

const columns = "grid grid-cols-[1fr_2fr_auto] sm:grid-cols-[1fr_2fr_7rem_auto] items-center gap-4";

function UserRow({ user, onChanged }: { user: ManagedUser; onChanged: (u: ManagedUser) => void }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);

  async function reveal() {
    setMessage(null);
    const res = await fetch(`/api/admin/users/${user.id}/password`, { cache: "no-store" }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (!res?.ok) setMessage({ text: json?.error ?? "Something went wrong", bad: true });
    else if (json.password === null) setMessage({ text: "This login was made before passwords could be shown. It appears here after their next login." });
    else setPassword(json.password);
  }

  async function change(patch: Record<string, unknown>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      onChanged(await send(`/api/admin/users/${user.id}`, "PATCH", patch));
      setMessage({ text: done });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : "Something went wrong", bad: true });
    } finally {
      setBusy(false);
    }
  }

  const access = LAB_PAGES.filter((p) => user.pages.includes(p.key)).map((p) => p.label).join(", ");
  const lastLogin = user.last_login_at
    ? new Date(user.last_login_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Copenhagen" })
    : "Never";

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`${columns} w-full px-5 py-3 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors`}
      >
        <span className={`truncate font-medium ${user.disabled ? "opacity-50" : ""}`}>{user.username}</span>
        <span className="truncate text-zinc-500">{user.disabled ? "Disabled" : access || "None"}</span>
        <span className="hidden sm:block text-zinc-500">{lastLogin}</span>
        <svg
          aria-hidden
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className={`text-zinc-400 transition-transform ${open ? "rotate-180" : ""}`}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div className="space-y-4 px-5 pt-2 pb-5">
          <PagePicker pages={user.pages} disabled={busy} onChange={(pages) => change({ pages }, "Access saved")} />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button className={button} onClick={() => (password === null ? reveal() : setPassword(null))}>
                {password === null ? "Reveal password" : "Hide password"}
              </button>
              {password !== null && <span className="font-mono text-sm break-all select-all">{password}</span>}
            </div>
            <button
              className={button}
              disabled={busy}
              onClick={() => change({ disabled: !user.disabled }, user.disabled ? "Account enabled again" : "Account disabled: logged out, no reminders. Their progress is kept.")}
            >
              {user.disabled ? "Enable account" : "Disable account"}
            </button>
          </div>
          {message && <p className={`text-xs ${message.bad ? "text-red-500" : "text-zinc-500"}`}>{message.text}</p>}
        </div>
      )}
    </div>
  );
}

export default function AdminDashboard({ initialUsers }: { initialUsers: ManagedUser[] }) {
  const [users, setUsers] = useState(initialUsers);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pages, setPages] = useState<PageKey[]>(["mandarin"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const others = users.filter((u) => u.role !== "admin");

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const user = await send("/api/admin/users", "POST", { username, password, pages });
      setUsers((u) => [...u, user]);
      setUsername("");
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Admin</h1>
        <p className="mt-1 text-sm text-zinc-500">
          Logins and the pages they can open. Everyone has their own data on every page and starts empty.
        </p>
      </div>

      <form onSubmit={create} className={`${card} space-y-4`}>
        <p className="font-medium">New login</p>
        <div className="grid sm:grid-cols-2 gap-3">
          <input className={input} placeholder="Username" aria-label="Username" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
          <input className={input} placeholder="Password" aria-label="Password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <PagePicker pages={pages} onChange={setPages} disabled={busy} />
        <div className="flex items-center gap-3">
          <button className={primary} disabled={busy || !username.trim() || !password}>
            Create login
          </button>
          {error && <p className="text-sm text-red-500">{error}</p>}
        </div>
      </form>

      {others.length > 0 && (
        <div className={`${card} !p-0 overflow-hidden divide-y divide-zinc-100 dark:divide-zinc-800`}>
          <div className={`${columns} px-5 py-2.5 text-xs font-medium text-zinc-500`}>
            <span>User</span>
            <span>Access</span>
            <span className="hidden sm:block">Last login</span>
            <span className="w-3.5" />
          </div>
          {others.map((u) => (
            <UserRow key={u.id} user={u} onChanged={(next) => setUsers((all) => all.map((x) => (x.id === next.id ? next : x)))} />
          ))}
        </div>
      )}
    </div>
  );
}
