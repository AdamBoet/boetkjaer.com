// The lab's pages. Shared by the menus, the access checks and /lab/admin.
export const LAB_PAGES = [
  { key: "overview", href: "/lab", label: "Overview", icon: "⊞" },
  { key: "mandarin", href: "/lab/hanzi", label: "Mandarin", icon: "字" },
  { key: "economy", href: "/lab/economy", label: "Economy", icon: "$" },
  { key: "weight", href: "/lab/weight", label: "Weight", icon: "⚖︎" },
  { key: "habits", href: "/lab/habits", label: "Habits", icon: "✓" },
] as const;

export type PageKey = (typeof LAB_PAGES)[number]["key"];
export const isPageKey = (k: unknown): k is PageKey => LAB_PAGES.some((p) => p.key === k);

// Off until every user has their own progress: before that, anyone let into
// Mandarin would grade Adam's cards.
export const MANDARIN_FOR_USERS = false;

export interface SessionUser {
  id: number;
  username: string;
  isAdmin: boolean;
  pages: PageKey[];
}

export function canOpen(user: SessionUser, page: PageKey) {
  if (user.isAdmin) return true;
  if (page === "mandarin" && !MANDARIN_FOR_USERS) return false;
  return user.pages.includes(page);
}

export function menuFor(user: SessionUser) {
  const items: { href: string; label: string; icon: string }[] = LAB_PAGES.filter((p) => canOpen(user, p.key));
  return user.isAdmin ? [...items, { href: "/lab/admin", label: "Admin", icon: "⚿" }] : items;
}
