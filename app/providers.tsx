"use client";
import { useEffect } from "react";
import { ThemeProvider } from "next-themes";
import { recordLaunchPath, syncPushSubscription } from "@/lib/push-client";
import { openSplash, registerSplash } from "@/lib/splash";

export default function Providers({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    recordLaunchPath();
    registerSplash();
    openSplash();
    syncPushSubscription().catch(() => {});
  }, []);

  return (
    // Fresh storage key: the old sunset-based auto mode saved "dark" for many
    // visitors under next-themes' default "theme" key, which would otherwise stick.
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} storageKey="theme-choice">
      {children}
    </ThemeProvider>
  );
}
