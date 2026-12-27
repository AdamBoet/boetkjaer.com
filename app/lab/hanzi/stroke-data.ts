import type { CharacterJson } from "hanzi-writer";

// Same files hanzi-writer's built-in loader uses. That loader has no timeout
// and keeps nothing for next time, so on a bad connection the writing box
// silently ignored all input until (or unless) the download finished.
const DATA_URL = "https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1";
// The version is part of the URL, so saved entries never go stale.
const CACHE_NAME = "hanzi-stroke-data";
const TIMEOUT_MS = 8000;

const loads = new Map<string, Promise<CharacterJson>>();

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null; // unavailable (e.g. private browsing) — just use the network
  }
}

async function load(character: string): Promise<CharacterJson> {
  const url = `${DATA_URL}/${encodeURIComponent(character)}.json`;
  const cache = await openCache();
  try {
    const saved = await cache?.match(url);
    if (saved) return await saved.json();
  } catch {
    // Unreadable entry — download it again below.
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`Stroke data for ${character}: HTTP ${res.status}`);
    const copy = res.clone();
    const data: CharacterJson = await res.json();
    cache?.put(url, copy).catch(() => {}); // storage full — still usable now
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/** Shared per character, so a preload and the writing box never download twice. A failure is forgotten, so calling again retries. */
export function loadStrokeData(character: string): Promise<CharacterJson> {
  let promise = loads.get(character);
  if (!promise) {
    promise = load(character);
    loads.set(character, promise);
    promise.catch(() => loads.delete(character));
  }
  return promise;
}

export function preloadStrokeData(characters: string[]) {
  for (const character of characters) loadStrokeData(character).catch(() => {});
}
