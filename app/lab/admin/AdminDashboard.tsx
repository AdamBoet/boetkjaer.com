"use client";

import { useState, type FormEvent } from "react";
import { LAB_PAGES, MANDARIN_FOR_USERS, type PageKey } from "@/lib/pages";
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
        const unavailable = key === "mandarin" && !MANDARIN_FOR_USERS;
        return (
          <label key={key} className={`flex items-center gap-2 text-sm ${unavailable ? "opacity-50" : ""}`}>
            <input
              type="checkbox"
              checked={pages.includes(key)}
              disabled={disabled || unavailable}
              onChange={(e) => onChange(e.target.checked ? [...pages, key] : pages.filter((p) => p !== key))}
            />
            {label}
            {key !== "mandarin" && <span className="text-xs text-amber-600 dark:text-amber-500">your data</span>}
          </label>
        );
      })}
    </div>
  );
}

function UserCard({ user, onChanged }: { user: ManagedUser; onChanged: (u: ManagedUser) => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);
  const isAdmin = user.role === "admin";

  async function change(patch: Record<string, unknown>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      onChanged(await send(`/api/admin/users/${user.id}`, "PATCH", patch));
      setMessage({ text: done });
      return true;
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : "Something went wrong", bad: true });
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`${card} space-y-4`}>
      <div className="flex items-start justify-between gap-3">
        <div className={user.disabled ? "opacity-50" : ""}>
          <p className="font-medium">{user.username ?? "You"}</p>
          <p className="text-xs text-zinc-500">
            {isAdmin ? "Admin, sees everything" : user.disabled ? "Disabled, can't log in" : "User"}
            {" · "}
            {user.last_login_at
              ? `last login ${new Date(user.last_login_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Copenhagen" })}`
              : "never logged in"}
          </p>
        </div>
        {!isAdmin && (
          <button
            className={button}
            disabled={busy}
            onClick={() => change({ disabled: !user.disabled }, user.disabled ? "Enabled again" : "Disabled and logged out. Their progress is kept.")}
          >
            {user.disabled ? "Enable" : "Disable"}
          </button>
        )}
      </div>

      {!isAdmin && <PagePicker pages={user.pages} disabled={busy} onChange={(pages) => change({ pages }, "Access saved")} />}

      <form
        className="flex gap-2 max-w-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await change({ password }, "New password saved. Other devices were logged out.")) setPassword("");
        }}
      >
        <input
          className={input}
          type="text"
          autoComplete="off"
          placeholder="New password"
          aria-label={`New password for ${user.username ?? "you"}`}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button className={`${button} shrink-0`} disabled={busy || !password}>
          Set
        </button>
      </form>
      {message && <p className={`text-xs ${message.bad ? "text-red-500" : "text-zinc-500"}`}>{message.text}</p>}
    </div>
  );
}

export default function AdminDashboard({ initialUsers }: { initialUsers: ManagedUser[] }) {
  const [users, setUsers] = useState(initialUsers);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pages, setPages] = useState<PageKey[]>(MANDARIN_FOR_USERS ? ["mandarin"] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
          Logins and the pages they can open. Pages marked &quot;your data&quot; show your own numbers; others can look but not change them.
        </p>
      </div>

      <form onSubmit={create} className={`${card} space-y-4`}>
        <p className="font-medium">New login</p>
        <div className="grid sm:grid-cols-2 gap-3">
          <input className={input} placeholder="Username" aria-label="Username" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
          <input className={input} placeholder="Password (8 characters or more)" aria-label="Password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <PagePicker pages={pages} onChange={setPages} disabled={busy} />
        {!MANDARIN_FOR_USERS && <p className="text-xs text-zinc-500">Mandarin can be turned on once each user has their own progress.</p>}
        <div className="flex items-center gap-3">
          <button className={primary} disabled={busy || !username.trim() || !password}>
            Create login
          </button>
          {error && <p className="text-sm text-red-500">{error}</p>}
        </div>
      </form>

      {users.map((u) => (
        <UserCard key={u.id} user={u} onChanged={(next) => setUsers((all) => all.map((x) => (x.id === next.id ? next : x)))} />
      ))}
    </div>
  );
}
