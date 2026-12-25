"use client";

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { useTheme } from "next-themes";
import { cardDueDiff } from "./card-utils";

export interface HanziCard {
  character: string;
  rank: number;
  pronunciation: string;
  front: string;
  components?: string;
  examples?: string;
  picture_url?: string | null;
  daily_words?: string | null;
  daily_words_audio_url?: string | null;
  note_id: number;
  card_id?: number;
  interval?: number;
  reps?: number;
  lapses?: number;
  factor?: number;
  queue?: number;
  due?: number;
  type?: number;
  learning_step?: number | null;
  mod?: number | null;
}

// percentile 0 = easiest (green), 0.5 = yellow, 1 = hardest (red)
// hue: 120 (green) → 60 (yellow) → 0 (red)
export function tileClass(): string {
  return "flex flex-col items-center justify-center rounded-md sm:rounded-lg border cursor-default py-1 px-0.5 sm:py-2.5 sm:px-1 transition-transform hover:scale-125 hover:z-10";
}

export function tileStyle(percentile?: number, isDark = true): Record<string, string> {
  if (percentile === undefined) {
    return isDark
      ? { backgroundColor: "hsl(0 0% 15%)", borderColor: "hsl(0 0% 28%)" }
      : { backgroundColor: "hsl(0 0% 93%)", borderColor: "hsl(0 0% 78%)" };
  }
  const hue = Math.round(120 * (1 - percentile));
  return isDark
    ? { backgroundColor: `hsl(${hue} 60% 20%)`, borderColor: `hsl(${hue} 65% 42%)` }
    : { backgroundColor: `hsl(${hue} 65% 78%)`, borderColor: `hsl(${hue} 55% 48%)` };
}

// Not studied yet, but the character is in one of your other decks (HSK,
// random words, 成语): first in line for a hanzi card.
export function otherDeckStyle(isDark = true): Record<string, string> {
  return isDark
    ? { backgroundColor: "hsl(212 35% 19%)", borderColor: "hsl(212 45% 40%)" }
    : { backgroundColor: "hsl(212 70% 92%)", borderColor: "hsl(212 55% 72%)" };
}

export function LegendSwatches({ withOtherDecks = false }: { withOtherDecks?: boolean }) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const items: [string, Record<string, string>][] = [
    ["Easy", tileStyle(0, isDark)],
    ["Harder", tileStyle(0.5, isDark)],
    ["Hardest", tileStyle(1, isDark)],
    ...(withOtherDecks ? [["In other decks", otherDeckStyle(isDark)] as [string, Record<string, string>]] : []),
  ];
  return (
    <>
      {items.map(([label, style]) => (
        <span key={label} className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ ...style, borderWidth: 1 }} />
          {label}
        </span>
      ))}
    </>
  );
}

// public/hanzi-frequency.json: the frequency list the nightly pipeline ranks
// hanzi cards by (Jun Da's ranks, traditional-only characters left out), so
// the table can show where the characters without a card yet sit. Built by
// mandarin-pipeline/tools/build_frequency.py.
export interface TopChar {
  r: number; // rank; numbers of left-out characters are skipped
  c: string;
  p: string; // pinyin, tone marks, readings joined by " / "
  m: string; // short CC-CEDICT gloss
}
export type FrequencyList = TopChar[];

// Ranks shown in full in the main table; past it only what's yours.
const TOP_TABLE = 3000;

// A word from another deck (HSK, random words, 成语) that uses a character.
export interface DeckWord {
  word: string;
  pinyin?: string | null;
  meaning?: string | null;
}

type GridItem =
  | { kind: "card"; key: string; rank: number; card: HanziCard }
  | { kind: "gap"; key: string; rank: number; character: string; pinyin: string; meaning: string; rare?: boolean };

// Two tables, both in rank order. `main`: the deck's cards plus a faded
// tile for every top-3000 rank without a card yet. `extra`: only what lies
// past rank 3000 and matters to you, i.e. cards out there (filled in from
// other decks) and other-deck characters still waiting for one, each at its
// true rank; never the rest of the frequency list.
function gridItems(cards: HanziCard[], freq?: FrequencyList, otherDeckWords?: Map<string, DeckWord[]>) {
  const items: GridItem[] = cards.map((card) => ({ kind: "card", key: `c${card.note_id}`, rank: card.rank, card }));
  if (freq) {
    const have = new Set(cards.map((c) => c.character));
    freq.forEach((t) => {
      const rank = t.r;
      if (have.has(t.c) || (rank > TOP_TABLE && !otherDeckWords?.has(t.c))) return;
      items.push({ kind: "gap", key: `g${rank}`, rank, character: t.c, pinyin: t.p, meaning: t.m });
    });
  }
  // Stable: two items on one rank keep cards first, in fetch order.
  items.sort((a, b) => a.rank - b.rank);
  const cutoff = freq ? TOP_TABLE : Infinity;
  // Characters from your words that the frequency list doesn't rank at all
  // (it stops around 8,900): no rank, so no hanzi card either.
  const rare: GridItem[] = [];
  if (freq && otherDeckWords) {
    const ranked = new Set(freq.map((t) => t.c));
    const have = new Set(cards.map((c) => c.character));
    for (const ch of otherDeckWords.keys()) {
      if (ranked.has(ch) || have.has(ch)) continue;
      rare.push({ kind: "gap", key: `r${ch}`, rank: Infinity, character: ch, pinyin: "", meaning: "", rare: true });
    }
  }
  return { main: items.filter((i) => i.rank <= cutoff), extra: items.filter((i) => i.rank > cutoff), rare };
}

const rankLabel = (item: GridItem) => (item.kind === "gap" && item.rare ? "9000+" : String(item.rank));

// The other-deck words an unstudied character appears in.
function DeckWords({ words }: { words: DeckWord[] }) {
  const shown = words.slice(0, 5);
  return (
    <div className="space-y-1 border-t border-zinc-100 dark:border-zinc-800 pt-2">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-sky-600 dark:text-sky-400">In your words</p>
      {shown.map((w) => (
        <p key={w.word} className="text-xs leading-snug">
          <span className="text-zinc-900 dark:text-zinc-100">{w.word}</span>
          {w.pinyin && <span className="text-zinc-500 dark:text-zinc-400"> {w.pinyin}</span>}
          {w.meaning && <span className="block text-zinc-500 dark:text-zinc-400 line-clamp-1">{w.meaning}</span>}
        </p>
      ))}
      {words.length > shown.length && <p className="text-[10px] text-zinc-400">+{words.length - shown.length} more</p>}
    </div>
  );
}

function GapTooltip({ item, words }: { item: Extract<GridItem, { kind: "gap" }>; words?: DeckWord[] }) {
  return (
    <div className="w-56 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-2xl p-3.5 space-y-3 text-sm text-zinc-900 dark:text-zinc-100">
      <div className="flex items-start gap-3">
        <span className="text-4xl leading-none">{item.character}</span>
        <div className="min-w-0">
          {item.pinyin && <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-snug">{item.pinyin}</p>}
          {item.meaning && <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-snug mt-0.5 line-clamp-2">{item.meaning}</p>}
        </div>
      </div>
      <p className="text-xs text-zinc-500">Not in your deck yet · {item.rare ? "very rare, not ranked" : `#${item.rank}`}</p>
      {words && <DeckWords words={words} />}
    </div>
  );
}

export function computeTooltipPos(x: number, y: number): Record<string, number> {
  if (typeof window === "undefined") return { left: x + 18, top: y - 12 };
  return {
    left: Math.min(x + 18, window.innerWidth - 240),
    top: Math.max(8, Math.min(y - 12, window.innerHeight - 280)),
  };
}

function relativeTime(unixSeconds: number): string {
  const diffS = Date.now() / 1000 - unixSeconds;
  if (diffS < 3600) return "< 1 hr ago";
  if (diffS < 86400) return `${Math.floor(diffS / 3600)}h ago`;
  const d = Math.floor(diffS / 86400);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

function dueSoon(card: HanziCard): string | null {
  const diff = cardDueDiff(card);
  if (diff === null) return null;
  if (diff < 0) return "Overdue";
  if (diff === 0) return "Due today";
  return `Due in ${diff}d`;
}

export function Tooltip({ card, percentile, words }: { card: HanziCard; percentile?: number; words?: DeckWord[] }) {
  const due = dueSoon(card);

  const diffPct = percentile != null ? Math.round(percentile * 100) : null;
  const hue = percentile != null ? Math.round(120 * (1 - percentile)) : null;
  const diffLabel =
    percentile == null ? null
    : percentile < 0.25 ? "Easy"
    : percentile < 0.5  ? "Average"
    : percentile < 0.75 ? "Hard"
    : "Very hard";

  return (
    <div className="w-56 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-2xl p-3.5 space-y-3 text-sm text-zinc-900 dark:text-zinc-100">
      <div className="flex items-start gap-3">
        <span className="text-4xl leading-none">{card.character}</span>
        <div className="min-w-0">
          <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-snug">{card.pronunciation}</p>
          <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-snug mt-0.5 line-clamp-2">{card.front}</p>
        </div>
      </div>

      {diffLabel && hue != null && (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="text-zinc-500">Difficulty</span>
            <span className="font-semibold" style={{ color: `hsl(${hue} 80% 60%)` }}>{diffLabel} · {diffPct}%</span>
          </div>
          <div className="h-1 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
            <div
              style={{ width: `${diffPct}%`, backgroundColor: `hsl(${hue} 70% 50%)` }}
              className="h-full rounded-full"
            />
          </div>
        </div>
      )}

      {(card.interval != null || card.reps != null || card.lapses != null) && (
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
          {card.interval != null && (
            <>
              <span className="text-zinc-500">Interval</span>
              <span className="text-zinc-700 dark:text-zinc-200">{card.interval} days</span>
            </>
          )}
          {card.reps != null && (
            <>
              <span className="text-zinc-500">Reviews</span>
              <span className="text-zinc-700 dark:text-zinc-200">{card.reps}×</span>
            </>
          )}
          {card.lapses != null && (
            <>
              <span className="text-zinc-500">Lapses</span>
              <span className={card.lapses > 0 ? "text-red-500" : "text-zinc-700 dark:text-zinc-200"}>{card.lapses}</span>
            </>
          )}
          {due && (
            <>
              <span className="text-zinc-500">Next due</span>
              <span className={due === "Overdue" || due === "Due today" ? "text-amber-500" : "text-zinc-700 dark:text-zinc-200"}>
                {due}
              </span>
            </>
          )}
        </div>
      )}

      {words && <DeckWords words={words} />}
    </div>
  );
}

export default function CharacterGrid({
  cards,
  scoreMap,
  freq,
  otherDeckWords,
}: {
  cards: HanziCard[];
  scoreMap?: Map<number, number>;
  freq?: FrequencyList;
  otherDeckWords?: Map<string, DeckWord[]>;
}) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const { main, extra, rare } = useMemo(() => gridItems(cards, freq, otherDeckWords), [cards, freq, otherDeckWords]);
  const [hovered, setHovered] = useState<GridItem | null>(null);
  const [pinned, setPinned] = useState<GridItem | null>(null);
  const [hoverPos, setHoverPos] = useState({ x: 0, y: 0 });
  const [pinnedPos, setPinnedPos] = useState({ x: 0, y: 0 });
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollingUntil = useRef(0);

  useEffect(() => {
    const markScrolling = () => { scrollingUntil.current = Date.now() + 200; };
    window.addEventListener("wheel", markScrolling, { passive: true });
    window.addEventListener("scroll", markScrolling, { passive: true });
    return () => {
      window.removeEventListener("wheel", markScrolling);
      window.removeEventListener("scroll", markScrolling);
    };
  }, []);

  useEffect(() => () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (showTimer.current) clearTimeout(showTimer.current);
  }, []);

  const scheduleHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => { setHovered(null); setPinned(null); }, 120);
  }, []);

  const cancelHide = useCallback(() => {
    if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null; }
  }, []);

  const scheduleShow = useCallback((item: GridItem) => {
    if (showTimer.current) clearTimeout(showTimer.current);
    showTimer.current = setTimeout(() => {
      if (Date.now() < scrollingUntil.current) return;
      setHovered(item);
    }, 220);
  }, []);

  const cancelShow = useCallback(() => {
    if (showTimer.current) { clearTimeout(showTimer.current); showTimer.current = null; }
  }, []);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!pinned) setHoverPos({ x: e.clientX, y: e.clientY });
  }, [pinned]);

  const handleTileClick = useCallback((e: React.MouseEvent<HTMLDivElement>, item: GridItem) => {
    e.stopPropagation();
    cancelShow();
    if (pinned?.key === item.key) { setPinned(null); return; }
    setPinnedPos({ x: e.clientX, y: e.clientY });
    setPinned(item);
  }, [pinned, cancelShow]);

  // Unstudied tiles (a card with no reviews yet, or no card at all) go blue
  // when the character is in another deck; studied ones keep their colour.
  const tileStyleFor = (item: GridItem) => {
    const studied = item.kind === "card" && (item.card.reps ?? 0) > 0;
    const ch = item.kind === "gap" ? item.character : item.card.character;
    if (!studied && otherDeckWords?.has(ch)) return otherDeckStyle(isDark);
    return item.kind === "gap" ? tileStyle(undefined, isDark) : tileStyle(scoreMap?.get(item.card.note_id), isDark);
  };

  const active = pinned ?? hovered;
  const tooltip = !active ? null : active.kind === "gap" ? (
    <GapTooltip item={active} words={otherDeckWords?.get(active.character)} />
  ) : (
    <Tooltip
      card={active.card}
      percentile={scoreMap?.get(active.card.note_id)}
      words={(active.card.reps ?? 0) > 0 ? undefined : otherDeckWords?.get(active.card.character)}
    />
  );
  const tooltipX = pinned ? pinnedPos.x : hoverPos.x;
  const tooltipY = pinned ? pinnedPos.y : hoverPos.y;

  const renderTiles = (items: GridItem[]) => (
    <div className="grid gap-0.5 sm:gap-1.5 [grid-template-columns:repeat(5,minmax(0,1fr))] sm:[grid-template-columns:repeat(15,minmax(0,1fr))]">
      {items.map((item) => (
          <div
            key={item.key}
            className={`${tileClass()} ${item.kind === "gap" ? (otherDeckWords?.has(item.character) ? "border-dashed opacity-75" : "border-dashed opacity-40") : ""}`}
            style={tileStyleFor(item)}
            onMouseEnter={() => { cancelHide(); if (!pinned) scheduleShow(item); }}
            onMouseLeave={() => { cancelShow(); scheduleHide(); }}
            onClick={(e) => handleTileClick(e, item)}
          >
            <span className="text-sm sm:text-xl leading-none select-none">{item.kind === "gap" ? item.character : item.card.character}</span>
            <span className="text-[9px] sm:text-[10px] text-zinc-500 dark:text-zinc-500 mt-0.5 sm:mt-1 tabular-nums">{rankLabel(item)}</span>
          </div>
        ))}
    </div>
  );

  return (
    <div onMouseMove={handleMouseMove} onMouseLeave={scheduleHide} onClick={() => setPinned(null)}>
      {renderTiles(main)}
      {extra.length > 0 && (
        <>
          <div className="flex items-center gap-3 my-5 text-xs text-zinc-400 dark:text-zinc-500">
            <span className="flex-1 border-t border-dashed border-zinc-300 dark:border-zinc-700" />
            Beyond rank {TOP_TABLE.toLocaleString("en-US")}
            <span className="flex-1 border-t border-dashed border-zinc-300 dark:border-zinc-700" />
          </div>
          {renderTiles(extra)}
        </>
      )}
      {rare.length > 0 && (
        <>
          <div className="flex items-center gap-3 my-5 text-xs text-zinc-400 dark:text-zinc-500">
            <span className="flex-1 border-t border-dashed border-zinc-300 dark:border-zinc-700" />
            Very rare · rank 9,000+
            <span className="flex-1 border-t border-dashed border-zinc-300 dark:border-zinc-700" />
          </div>
          {renderTiles(rare)}
        </>
      )}

      {pinned && (
        <div className="sm:hidden fixed inset-0 z-40" onClick={() => setPinned(null)} />
      )}
      {tooltip && (
        <>
          <div
            className="sm:hidden fixed bottom-4 left-0 right-0 z-50 flex justify-center px-4"
            onClick={(e) => e.stopPropagation()}
          >
            {tooltip}
          </div>
          <div
            className={`hidden sm:block fixed z-50 ${pinned ? "" : "pointer-events-none"}`}
            style={computeTooltipPos(tooltipX, tooltipY)}
            onMouseEnter={cancelHide}
            onMouseLeave={scheduleHide}
            onMouseMove={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {tooltip}
          </div>
        </>
      )}
    </div>
  );
}
