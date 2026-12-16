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

// Adam. Owns everything from before there were users, and what the nightly
// pipeline and the bank import write.
export const ADMIN_USER_ID = 1;

export interface SessionUser {
  id: number;
  username: string;
  isAdmin: boolean;
  pages: PageKey[];
}

export function canOpen(user: SessionUser, page: PageKey) {
  return user.isAdmin || user.pages.includes(page);
}

export function menuFor(user: SessionUser) {
  const items: { href: string; label: string; icon: string }[] = LAB_PAGES.filter((p) => canOpen(user, p.key));
  return user.isAdmin ? [...items, { href: "/lab/admin", label: "Admin", icon: "⚿" }] : items;
}
