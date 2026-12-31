"use client";

import { useIsAdmin } from "@/app/components/UserContext";
import { Fragment, useMemo, useRef, useState, useEffect } from "react";
import { useTheme } from "next-themes";
import { type HanziCard, type DeckWord } from "./CharacterGrid";
import Hsk3Grid, { type Hsk3Coverage } from "./Hsk3Grid";
import { LEVELS } from "./hsk3-levels";
import FlashcardTab, { type WordPhrase, type DeckKey, type CardStatPatch, type TodayCounts, isNeverStudied } from "./FlashcardTab";
import { LearnedWordsProvider } from "./WordLookup";
import HanziTab from "./HanziTab";
import BrowseTab from "./BrowseTab";
import StatsTab from "./StatsTab";
import TextTab from "./TextTab";
import SongsTab from "./SongsTab";
import { useReviewing } from "../../components/ReviewingContext";
import { enablePush, pushSupported } from "@/lib/push-client";
import type { RecentReviews } from "@/lib/review-log";

const NOTIFICATION_PROMPT_SEEN_KEY = "hanziNotificationPromptSeen";

// Asked once, the first time the app is opened on a device, rather than
// buried as a settings toggle — lets the daily sentence-refresh cron (runs
// on GitHub Actions, see mandarin-pipeline/daily_refresh.py)
// notify an installed iOS/Android PWA when it finishes, via Web Push.
function NotificationPrompt() {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!pushSupported()) return;
    if (!window.matchMedia("(max-width: 767px)").matches) return; // mobile only, not desktop
    if (localStorage.getItem(NOTIFICATION_PROMPT_SEEN_KEY)) return;
    if (Notification.permission !== "default") return;
    setVisible(true);
  }, []);

  function dismiss() {
    localStorage.setItem(NOTIFICATION_PROMPT_SEEN_KEY, "1");
    setVisible(false);
  }

  async function enable() {
    setBusy(true);
    try {
      await enablePush();
    } catch {
      // Ignore — worst case the user just doesn't get notifications.
    }
    dismiss();
  }

  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-2xl p-5 space-y-3">
        <p className="font-medium text-zinc-900 dark:text-zinc-100">Enable notifications?</p>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Get notified on this device when the nightly sentence refresh finishes.
        </p>
        <div className="flex justify-end gap-2 pt-1">
          <button
            onClick={dismiss}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg text-sm font-medium text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-50"
          >
            Not now
          </button>
          <button
            onClick={enable}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg text-sm font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 transition-opacity disabled:opacity-50"
          >
            {busy ? "..." : "Enable"}
          </button>
        </div>
      </div>
    </div>
  );
}

type Stats = {
  learnedCount: number;
  updatedAt: string;
  year: number;
  dayOfYear: number;
  daysInYear: number;
};

export default function HanziDashboard({
  initialStats,
  initialCards,
  hsk3Coverage: initialHsk3Coverage,
  wordsPhrases: initialWordsPhrases,
  recentReviews,
}: {
  initialStats: Stats;
  initialCards: HanziCard[];
  hsk3Coverage: Hsk3Coverage;
  wordsPhrases: WordPhrase[];
  recentReviews: RecentReviews | null;
}) {
  const isAdmin = useIsAdmin();
  const lastToday = useRef<TodayCounts | null>(null);
  const [stats] = useState(initialStats);
  const [cards, setCards] = useState(initialCards);
  const [hsk3Coverage, setHsk3Coverage] = useState(initialHsk3Coverage);
  const [wordsPhrases, setWordsPhrases] = useState(initialWordsPhrases);

  // Every character in your random words and 成语 (added from things you
  // came across) and in the HSK words you have reviewed at least once (the
  // HSK deck holds many words not started yet, e.g. most of HSK 6 and 7-9),
  // with the words it appears in: the characters the nightly pipeline gives
  // a hanzi card first. The Hanzi table tints the not-yet-studied ones blue
  // and lists the words in their tooltip.
  const otherDeckWords = useMemo(() => {
    const map = new Map<string, DeckWord[]>();
    const add = (w: DeckWord) => {
      for (const ch of new Set(Array.from(w.word.trim()))) {
        if (!/\p{Script=Han}/u.test(ch)) continue;
        const list = map.get(ch) ?? [];
        if (!list.some((x) => x.word === w.word)) list.push(w);
        map.set(ch, list);
      }
    };
    for (const w of wordsPhrases) if (w.word) add({ word: w.word.trim(), pinyin: w.pinyin, meaning: w.meaning });
    for (const { key } of LEVELS) for (const w of hsk3Coverage.levels[key] ?? []) if (w.known && !isNeverStudied(w.reps)) add({ word: w.word, pinyin: w.pinyin, meaning: w.meaning });
    return map;
  }, [hsk3Coverage, wordsPhrases]);

  // Words that get the green "Learned" check in any lookup popup, on every
  // tab: a hanzi character once reviewed, plus every known HSK word, random
  // word and idiom of two or more characters. A single character counts only
  // through its hanzi card: having 丢 as an HSK word doesn't mean you can
  // write it. Rebuilt from the live state, so a first review or a newly known
  // HSK word shows up straight away.
  const learnedWords = useMemo(() => {
    const set = new Set<string>();
    const addWord = (word: string) => {
      if (Array.from(word).length > 1) set.add(word);
    };
    for (const c of cards) if (!isNeverStudied(c.reps)) set.add(c.character);
    for (const { key } of LEVELS)
      for (const w of hsk3Coverage.levels[key] ?? []) if (w.known && (isAdmin || !isNeverStudied(w.reps))) addWord(w.word);
    for (const w of wordsPhrases) if (w.word) addWord(w.word.trim());
    return set;
  }, [cards, hsk3Coverage, wordsPhrases, isAdmin]);
  // Adam only adds words to his deck that he knows, so for him "known" is the
  // deck. Everyone else starts with the whole deck and knows what they've reviewed.
  const gridCoverage = useMemo(() => {
    if (isAdmin) return hsk3Coverage;
    const summary = Object.fromEntries(
      Object.entries(hsk3Coverage.levels).map(([key, words]) => [
        key,
        { total: words.length, known: words.filter((w) => w.known && !isNeverStudied(w.reps)).length },
      ])
    );
    return { ...hsk3Coverage, summary };
  }, [hsk3Coverage, isAdmin]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"flashcards" | "hanzi" | "hsk3" | "browse" | "text" | "songs" | "stats">("flashcards");
  // Bridges the flashcard review's "open in Browse" shortcut (B) to the
  // Browse tab, which reads it once, jumps to that row, then clears it.
  const [focusCard, setFocusCard] = useState<{ source: DeckKey; dbId: number | string } | null>(null);
  // Hides the header + tab bar while an actual flashcard review session is
  // active (not the deck-menu screen), so the review gets the full page.
  const { reviewing, setReviewing } = useReviewing();
  // Grading writes straight to Supabase but never touched this component's
  // own `cards`/`hsk3Coverage`/`wordsPhrases` state — so the deck menu kept
  // showing whatever counts were true when the page first loaded, no matter
  // how many cards got graded in between. Patch the same fields locally,
  // live, every time a card's status actually changes (grade or undo), so
  // the counts stay honest throughout the session instead of only catching
  // up once it ends.
  function handleCardUpdated(source: DeckKey, dbId: number | string, rawPatch: CardStatPatch) {
    // A null `due` (graduated cards use a day-based interval instead) means
    // "not applicable" here same as `undefined` does for these display
    // types — they just never modeled the null case locally.
    const patch = { ...rawPatch, due: rawPatch.due ?? undefined };
    if (source === "hanzi") {
      setCards((prev) => prev.map((c) => (c.note_id === dbId ? { ...c, ...patch } : c)));
      return;
    }
    if (source === "random_words" || source === "idioms") {
      setWordsPhrases((prev) =>
        prev.map((w) => (w.source === source && w.note_id === dbId ? { ...w, ...patch } : w))
      );
      return;
    }
    // hsk3: dbId is the word itself, and words are nested per HSK level —
    // same lookup approach as handleToggleHsk3Known below.
    setHsk3Coverage((cov) => {
      const levels = { ...cov.levels };
      for (const [levelKey, words] of Object.entries(levels)) {
        const idx = words.findIndex((w) => w.word === dbId);
        if (idx === -1) continue;
        const updatedWords = [...words];
        updatedWords[idx] = { ...words[idx], ...patch };
        levels[levelKey] = updatedWords;
        break;
      }
      return { ...cov, levels };
    });
  }
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 3000);
    return () => clearTimeout(t);
  }, [error]);

  // Adding an HSK word to (or pausing it from) your active
  // study set. Updates local state optimistically, then confirms with the
  // API; a failure reverts the optimistic change.
  async function handleToggleHsk3Known(word: string, known: boolean) {
    const prevCoverage = hsk3Coverage;
    setHsk3Coverage((cov) => {
      const levels = { ...cov.levels };
      const summary = { ...cov.summary };
      for (const [levelKey, words] of Object.entries(levels)) {
        const idx = words.findIndex((w) => w.word === word);
        if (idx === -1) continue;
        const current = words[idx];
        if (current.known === known) break;
        const updatedWords = [...words];
        updatedWords[idx] = known
          ? {
              ...current,
              known: true,
              ...(current.reps == null
                ? { interval: 0, reps: 0, lapses: 0, factor: 2500, queue: 0, due: 0, type: 0, mod: Math.floor(Date.now() / 1000) }
                : {}),
            }
          : { ...current, known: false };
        levels[levelKey] = updatedWords;
        const s = summary[levelKey] ?? { total: words.length, known: 0 };
        summary[levelKey] = { ...s, known: s.known + (known ? 1 : -1) };
        break;
      }
      return { ...cov, levels, summary };
    });

    try {
      const res = await fetch("/api/hsk3-toggle-known", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ word, known }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed to update word");
    } catch (e) {
      setHsk3Coverage(prevCoverage);
      setError(e instanceof Error ? e.message : "Failed to update word");
    }
  }

  return (
    <LearnedWordsProvider words={learnedWords}>
    <div className={`w-full space-y-8 ${isAdmin ? "-mt-20 pt-4 md:mt-0 md:pt-0" : ""}`}>
      {isAdmin && <NotificationPrompt />}
      {!reviewing && (
        <div className="flex items-center gap-1 overflow-x-auto overflow-y-hidden -mx-1 px-1 border-b border-zinc-200 dark:border-zinc-800">
          {(["flashcards", "hanzi", "hsk3", "browse", "stats", "text", "songs"] as const).filter((t) => isAdmin || t !== "songs").map((t) => (
            <Fragment key={t}>
              {t === "text" && <span aria-hidden className="shrink-0 h-4 w-px mx-2 bg-zinc-300 dark:bg-zinc-700" />}
              <button
                onClick={() => setTab(t)}
                className={`shrink-0 whitespace-nowrap px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                  tab === t
                    ? "border-zinc-800 dark:border-zinc-200 text-zinc-900 dark:text-zinc-100"
                    : "border-transparent text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300"
                }`}
              >
                {t === "flashcards"
                  ? "Flashcards"
                  : t === "hanzi"
                  ? "Hanzi"
                  : t === "hsk3"
                  ? "HSK 3.0"
                  : t === "browse"
                  ? "Browse"
                  : t === "text"
                  ? "Pinyin game"
                  : t === "songs"
                  ? "Songs"
                  : "Statistics"}
              </button>
            </Fragment>
          ))}
        </div>
      )}

      {tab === "flashcards" && (
        <FlashcardTab
          cards={cards}
          hsk3Coverage={hsk3Coverage}
          wordsPhrases={wordsPhrases}
          recentReviews={recentReviews}
          lastToday={lastToday}
          onJumpToCard={(c) => {
            // Jumping to Browse mid-review unmounts FlashcardTab (it only
            // renders while tab === "flashcards"), so nothing else would
            // ever flip `reviewing` back off — leaving the shared tab bar
            // permanently hidden with no way to navigate anywhere else.
            setReviewing(false);
            setFocusCard(c);
            setTab("browse");
          }}
          onReviewingChange={setReviewing}
          onCardUpdated={handleCardUpdated}
        />
      )}

      {tab === "hsk3" && (
        <div className="space-y-4">
          <Hsk3Grid coverage={gridCoverage} isDark={isDark} onToggleKnown={handleToggleHsk3Known} />
          {error && <p className="text-xs text-red-500">{error}</p>}
        </div>
      )}

      {tab === "hanzi" && (
        <>
          <HanziTab cards={cards} hsk3Coverage={hsk3Coverage} stats={stats} isDark={isDark} otherDeckWords={otherDeckWords} />
        </>
      )}

      {tab === "browse" && (
        <BrowseTab
          cards={cards}
          hsk3Coverage={hsk3Coverage}
          wordsPhrases={wordsPhrases}
          focusCard={focusCard}
          onFocusHandled={() => setFocusCard(null)}
        />
      )}

      {tab === "text" && <TextTab />}

      {tab === "songs" && <SongsTab />}

      {tab === "stats" && <StatsTab cards={cards} hsk3Coverage={hsk3Coverage} wordsPhrases={wordsPhrases} />}
    </div>
    </LearnedWordsProvider>
  );
}
