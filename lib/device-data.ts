// Some things (deck limits, yearly goal, Pinyin game progress) are kept in
// this browser. When another user logs in on the same device, the previous
// user's values are set aside and come back at their next login.
const OWNER = "labUserId";
const stash = (id: string) => `labUserData:${id}`;
const SHARED = ["theme-choice"];

export function switchDeviceUser(userId: string) {
  const last = localStorage.getItem(OWNER);
  if (last === userId) return;
  // No owner yet: the data is from before accounts, so it's Adam's (user 1).
  const previous = last ?? "1";
  if (previous !== userId) {
    const keys = Object.keys(localStorage).filter((k) => k !== OWNER && !k.startsWith("labUserData:") && !SHARED.includes(k));
    // Written before anything is removed: if storage is full this throws and nothing is lost.
    localStorage.setItem(stash(previous), JSON.stringify(Object.fromEntries(keys.map((k) => [k, localStorage.getItem(k)]))));
    for (const k of keys) localStorage.removeItem(k);
    const saved = localStorage.getItem(stash(userId));
    if (saved) {
      for (const [k, v] of Object.entries(JSON.parse(saved) as Record<string, string>)) localStorage.setItem(k, v);
      localStorage.removeItem(stash(userId));
    }
  }
  localStorage.setItem(OWNER, userId);
}
