"use client";

import { createContext, useContext } from "react";
import type { SessionUser } from "@/lib/pages";

const UserContext = createContext<SessionUser | null>(null);

export function UserProvider({ user, children }: { user: SessionUser; children: React.ReactNode }) {
  return <UserContext.Provider value={user}>{children}</UserContext.Provider>;
}

export const useUser = () => useContext(UserContext);

// Only for what the screen shows; the API routes check access themselves.
export const useIsAdmin = () => useContext(UserContext)?.isAdmin ?? false;
