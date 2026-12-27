// Installs /sw.js, which shows the launch splash on phones (see that file).
// The same worker handles push notifications.
export function registerSplash() {
  if (!("serviceWorker" in navigator) || !location.pathname.startsWith("/lab")) return;
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
