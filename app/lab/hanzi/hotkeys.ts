import { useSyncExternalStore } from "react";

// Every rebindable hotkey, in one place: the review session, the trackpad
// toggle, the writing box and the pinyin game all ask hotkeyAction() what a
// key press means, and Settings → Hotkeys lists and changes them. Bindings
// are kept per browser, since only a device with a keyboard uses them.
// Esc isn't listed: it always means "back" and cancels a rebind.

export type HotkeyGroup = "review" | "pinyin";

export const HOTKEYS = [
  { id: "flip", group: "review", label: "Show answer / Good", key: "Space" },
  { id: "again", group: "review", label: "Again", key: "1" },
  { id: "hard", group: "review", label: "Hard", key: "2" },
  { id: "good", group: "review", label: "Good", key: "3" },
  { id: "easy", group: "review", label: "Easy", key: "4" },
  { id: "undo", group: "review", label: "Undo", key: "u" },
  { id: "redraw", group: "review", label: "Replay audio / redraw character", key: "r" },
  { id: "hint", group: "review", label: "Stroke hint", key: "h" },
  { id: "trackpad", group: "review", label: "Trackpad mode", key: "t" },
  { id: "edit", group: "review", label: "Edit card", key: "e" },
  { id: "browse", group: "review", label: "Open in Browse", key: "b" },
  { id: "tone1", group: "pinyin", label: "1st tone", key: "1" },
  { id: "tone2", group: "pinyin", label: "2nd tone", key: "2" },
  { id: "tone3", group: "pinyin", label: "3rd tone", key: "3" },
  { id: "tone4", group: "pinyin", label: "4th tone", key: "4" },
  { id: "tone5", group: "pinyin", label: "Neutral tone", key: "5" },
  { id: "tone5alt", group: "pinyin", label: "Neutral tone (second key)", key: "Space" },
] as const satisfies readonly { id: string; group: HotkeyGroup; label: string; key: string }[];

export type HotkeyId = (typeof HOTKEYS)[number]["id"];
export type Hotkeys = Record<HotkeyId, string>;

const STORAGE_KEY = "hanziHotkeys";
const DEFAULTS = Object.fromEntries(HOTKEYS.map((h) => [h.id, h.key])) as Hotkeys;
const NAMED_KEYS = ["Enter", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

const listeners = new Set<() => void>();
let current: Hotkeys | null = null;

function getHotkeys(): Hotkeys {
  if (current) return current;
  let keys = DEFAULTS;
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    const valid = HOTKEYS.filter((h) => typeof saved?.[h.id] === "string").map((h) => [h.id, saved[h.id]]);
    keys = { ...DEFAULTS, ...Object.fromEntries(valid) };
  } catch {
    // Blocked storage or a corrupt value: the defaults still work.
  }
  current = keys;
  return keys;
}

function setHotkeys(next: Hotkeys) {
  current = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  listeners.forEach((l) => l());
}

// The key of a press as it's stored, or null for one that can't be a hotkey
// (modifiers, shortcuts like Cmd+R, Esc, Tab, F-keys).
export function keyOf(e: KeyboardEvent): string | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  if (e.code === "Space") return "Space";
  if (NAMED_KEYS.includes(e.key)) return e.key;
  return [...e.key].length === 1 ? e.key.toLowerCase() : null;
}

export function hotkeyAction(e: KeyboardEvent, group: HotkeyGroup): HotkeyId | null {
  const key = keyOf(e);
  if (!key) return null;
  const keys = getHotkeys();
  return HOTKEYS.find((h) => h.group === group && keys[h.id] === key)?.id ?? null;
}

// A key already used in the same group is swapped, so no hotkey ever ends up
// without a key or sharing one.
export function rebindHotkey(id: HotkeyId, key: string) {
  const keys = getHotkeys();
  const group = HOTKEYS.find((h) => h.id === id)!.group;
  const other = HOTKEYS.find((h) => h.group === group && h.id !== id && keys[h.id] === key);
  setHotkeys({ ...keys, ...(other && { [other.id]: keys[id] }), [id]: key });
}

export function resetHotkeys() {
  setHotkeys(DEFAULTS);
}

export function useHotkeys(): { keys: Hotkeys; changed: boolean } {
  const keys = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getHotkeys,
    () => DEFAULTS
  );
  return { keys, changed: HOTKEYS.some((h) => keys[h.id] !== h.key) };
}

const KEY_LABELS: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

export function keyLabel(key: string): string {
  return KEY_LABELS[key] ?? (key.length === 1 ? key.toUpperCase() : key);
}
