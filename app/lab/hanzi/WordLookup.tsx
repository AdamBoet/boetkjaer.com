"use client";

// The Mandarin pages' one word-lookup popup: tap or hover any Chinese word
// for its CC-CEDICT entries, with a green check when the word is in one of
// the decks. Used by every tab that shows Chinese text.

import { createContext, useContext, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { parseComponents, lookupKey, type ComponentPart } from "./components-parse";

type PopupPos = { left: number; top: number; maxHeight: number };

// Where a lookup popup goes relative to the word that opened it. Always
// directly below the word (never above), centered on it and clamped so its
// estimated half-width never pushes past either screen edge (the popup is
// translateX(-50%)). Its height is capped to the room left below the word —
// the popup scrolls inside that cap, so a word with a very long sense list can
// never run off the screen. The 80px floor only matters for a word sitting
// right at the bottom edge, where a sliver of a popup would be useless.
function popupPlacement(rect: DOMRect, halfWidth: number): PopupPos {
  const gap = 8;
  const margin = 8;
  const left = Math.min(
    Math.max(rect.left + rect.width / 2, halfWidth + margin),
    window.innerWidth - halfWidth - margin
  );
  const below = window.innerHeight - rect.bottom - gap - margin;
  return { left, top: rect.bottom + gap, maxHeight: Math.max(below, 80) };
}

type WordEntry = { traditional: string; pinyin: string; meaning: string };
type WordSegment = { word: string; entries: WordEntry[] };

// Module-level (not per-component-instance) cache — every ClickableHanziWord
// across every card in a review session shares it, so re-showing a sentence
// (revisiting a card, or two cards sharing a common word) never re-fetches.
const wordLookupCache = new Map<string, WordSegment[]>();
// Separate in-flight map so a prefetch (see ReviewSession's queue-warming
// effect) and an immediate real use of the same text share one request
// instead of firing a redundant second fetch for whichever loses the race.
const wordLookupPending = new Map<string, Promise<WordSegment[] | null>>();

export async function fetchWordSegments(text: string): Promise<WordSegment[] | null> {
  const cached = wordLookupCache.get(text);
  if (cached) return cached;
  const pending = wordLookupPending.get(text);
  if (pending) return pending;
  const promise = (async () => {
    try {
      const res = await fetch(`/api/word-lookup?text=${encodeURIComponent(text)}`);
      if (!res.ok) return null;
      const data: { segments: WordSegment[] } = await res.json();
      wordLookupCache.set(text, data.segments);
      return data.segments;
    } catch {
      return null;
    } finally {
      wordLookupPending.delete(text);
    }
  })();
  wordLookupPending.set(text, promise);
  return promise;
}

// CC-CEDICT-sourced popup for a word not in the user's own hanzi deck (or a
// multi-character word, shown as a whole rather than character-by-character)
// — a word can have more than one entry (distinct reading + meaning, e.g.
// 东西 dōngxī "east and west" vs. dōngxi "thing/stuff"), so every entry is
// shown stacked, same as Pleco/MandarinSpot-style popups.
// Words in any deck (single characters only as a reviewed hanzi), for the green
// "Learned" check. Provided once by HanziDashboard around every tab, so a
// popup anywhere on the Mandarin pages sees the same set; context still
// reaches the popup through its createPortal.
const LearnedWordsContext = createContext<ReadonlySet<string>>(new Set());

export function LearnedWordsProvider({ words, children }: { words: ReadonlySet<string>; children: ReactNode }) {
  return <LearnedWordsContext.Provider value={words}>{children}</LearnedWordsContext.Provider>;
}

// `note` is a component's meaning as written on the card (ComponentsLine) —
// it can differ from the standalone dictionary sense, e.g. 王 standing for
// 玉 "jade" inside 珠, so it's shown above the entries rather than replacing
// them.
function WordInfoPopup({
  segment,
  maxHeight,
  note,
}: {
  segment: WordSegment;
  maxHeight?: number;
  note?: string | null;
}) {
  const traditional = segment.entries[0]?.traditional;
  // Keyed by the whole segment word: a multi-character word matches a deck
  // word (HSK, random words, idioms), a single character a hanzi card.
  const learned = useContext(LearnedWordsContext).has(segment.word);
  return (
    <div
      className="w-64 overflow-y-auto overscroll-contain rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-2xl p-3.5 text-sm text-left text-zinc-900 dark:text-zinc-100 space-y-2.5"
      style={{ maxHeight }}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-lg font-medium leading-none">
          {segment.word}
          {traditional && traditional !== segment.word && (
            <span className="text-zinc-400 dark:text-zinc-500 text-sm font-normal ml-1.5">[{traditional}]</span>
          )}
        </p>
        {learned && (
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0 text-emerald-600 dark:text-emerald-500"
            aria-label="Learned"
          >
            <title>Learned</title>
            <polyline points="20 6 9 17 4 12" />
          </svg>
        )}
      </div>
      {note && (
        <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-snug">
          <span className="text-zinc-400 dark:text-zinc-500">as a component: </span>
          {note}
        </p>
      )}
      {/* Rare components often have no CC-CEDICT entry of their own. */}
      {segment.entries.length === 0 && (
        <p className="text-xs text-zinc-400 dark:text-zinc-500 italic">No dictionary entry</p>
      )}
      <div className="space-y-2">
        {segment.entries.map((entry, i) => (
          <div key={i}>
            <p className="text-xs text-emerald-700 dark:text-emerald-500 font-medium leading-snug">{entry.pinyin}</p>
            <ul className="mt-0.5 space-y-0.5">
              {entry.meaning.split("/").map((sense, j) => (
                <li key={j} className="text-xs text-zinc-600 dark:text-zinc-300 leading-snug flex gap-1.5">
                  <span className="text-zinc-400 dark:text-zinc-600">•</span>
                  <span>{sense.trim()}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

// Renders a word/sentence with each recognized dictionary word clickable —
// segmented via /api/word-lookup (CC-CEDICT-based, covers ANY word, not
// just the user's own deck) so a multi-character word is one click target,
// not split per character. Only ever CC-CEDICT-sourced now — a character
// that also happens to be a card in the user's own deck used to keep
// showing that curated data instead, but that made otherwise-identical
// words look inconsistent depending on deck membership, so it was dropped
// in favor of one lookup, one style, everywhere. While the segmentation
// fetch is in flight, or if it fails, the text is just plain/non-
// interactive — never blocks, never shows stale or wrong data.
export function ClickableHanziWord({ text }: { text: string }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [segments, setSegments] = useState<WordSegment[] | null>(null);
  const [popupPos, setPopupPos] = useState<PopupPos | null>(null);
  // Set on a second tap within an already-open multi-character word, to
  // drill down from the whole word's meaning to just the specific
  // character tapped (e.g. 结账 shows "to pay the bill" first; tapping 账
  // again shows just 账's own entries). Index into the OPEN segment's own
  // characters, not a global position — comparing by index rather than the
  // character string itself avoids ambiguity when a word repeats a
  // character (e.g. 谢谢), so only the actual tapped one highlights.
  const [drillCharIndex, setDrillCharIndex] = useState<number | null>(null);
  const [drillSegments, setDrillSegments] = useState<WordSegment[] | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!text) {
      setSegments(null);
      return;
    }
    setSegments(null);
    let cancelled = false;
    fetchWordSegments(text).then((result) => {
      if (!cancelled) setSegments(result);
    });
    return () => {
      cancelled = true;
    };
  }, [text]);

  const shownIndex = openIndex ?? hoverIndex;
  const openSeg = openIndex !== null ? segments?.[openIndex] : null;
  const drillChar = openSeg && drillCharIndex !== null ? Array.from(openSeg.word)[drillCharIndex] : null;

  useEffect(() => {
    if (!drillChar) {
      setDrillSegments(null);
      return;
    }
    let cancelled = false;
    fetchWordSegments(drillChar).then((result) => {
      if (!cancelled) setDrillSegments(result);
    });
    return () => {
      cancelled = true;
    };
  }, [drillChar]);

  // Belt-and-suspenders dismissal: a native document-level *capture*-phase
  // listener, which runs before the browser even reaches any bubble-phase
  // handler — including React's own root-delegated dispatch, which is what
  // the card's tap-to-advance onClick is built on. Everything tried before
  // this (a portalled full-screen overlay div with stopPropagation, both on
  // the overlay and the popup) kept failing in practice for reasons that
  // couldn't be pinned down without a real device/browser to inspect — this
  // sidesteps all of that by intercepting at the lowest possible level,
  // independent of z-index, hit-testing, or React's portal event semantics.
  // Lets a tap on another interactive word through untouched (so switching
  // between words works normally) by checking for the shared
  // data-word-lookup-target marker; only a tap truly outside both the
  // popup and any word gets stopped here.
  useEffect(() => {
    if (shownIndex === null) return;
    function handleOutsideClick(e: MouseEvent) {
      const target = e.target as Node;
      if (popupRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest("[data-word-lookup-target]")) {
        // A word in this instance switches words itself; a word in another
        // instance opens its own popup, so this one has to close.
        if (!rootRef.current?.contains(target)) {
          setOpenIndex(null);
          setHoverIndex(null);
          setDrillCharIndex(null);
        }
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      setOpenIndex(null);
      setHoverIndex(null);
      setDrillCharIndex(null);
    }
    document.addEventListener("click", handleOutsideClick, true);
    return () => document.removeEventListener("click", handleOutsideClick, true);
  }, [shownIndex]);

  // Popup itself is portalled to <body>, positioned from the clicked/
  // hovered word's actual screen rect — a plain nested `absolute` span (the
  // original approach) only stacks correctly within its own stacking
  // context, and an ancestor elsewhere on the card (transforms/backdrops on
  // the review UI) was creating one, so the popup rendered *under* later
  // page content instead of always on top. Escaping to <body> sidesteps
  // that entirely.
  //
  // Click behavior on a multi-character segment progressively drills down:
  // 1st tap opens the whole word; a 2nd tap on any character within that
  // SAME already-open word switches to that one character's own entries
  // instead (e.g. 结账 → "to pay the bill" first, then tapping 账 again
  // shows just 账); tapping the same drilled-into character again backs
  // back out to the whole-word view. A single-character segment has
  // nothing to drill into, so it just toggles open/closed as before.
  function showAt(i: number, localIdx: number, segCharCount: number, kind: "click" | "hover", e: ReactMouseEvent<HTMLElement>) {
    // A popup opened by a click stays pinned where it was pressed — hovering
    // other words must not drag it around (the content is already pinned to
    // openIndex, only the position would follow the pointer).
    if (kind === "hover" && openIndex !== null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    // 140 = half of WordInfoPopup's w-64 (256px) plus a little slack.
    setPopupPos(popupPlacement(rect, 140));
    if (kind === "hover") {
      setHoverIndex(i);
      return;
    }
    if (openIndex === i && segCharCount > 1) {
      setDrillCharIndex((cur) => (cur === localIdx ? null : localIdx));
    } else if (openIndex === i) {
      setOpenIndex(null);
      setDrillCharIndex(null);
    } else {
      setOpenIndex(i);
      setDrillCharIndex(null);
    }
  }

  return (
    <span ref={rootRef}>
      {segments
        ? segments.map((seg, i) => {
            if (seg.entries.length === 0) return <span key={i}>{seg.word}</span>;
            const segChars = Array.from(seg.word);
            return (
              <span key={i}>
                {segChars.map((ch, localIdx) => {
                  // Whole word highlighted while it's open with nothing
                  // drilled into yet; once a specific character is drilled
                  // into, only that one character stays highlighted.
                  const highlighted =
                    openIndex === i && drillCharIndex !== null
                      ? drillCharIndex === localIdx
                      : shownIndex === i;
                  return (
                    <span
                      key={localIdx}
                      data-word-lookup-target
                      className={`cursor-pointer rounded transition-colors ${
                        highlighted ? "bg-blue-200 dark:bg-blue-900/60" : ""
                      }`}
                      onClick={(e) => {
                        e.stopPropagation();
                        showAt(i, localIdx, segChars.length, "click", e);
                      }}
                      onMouseEnter={(e) => showAt(i, localIdx, segChars.length, "hover", e)}
                      onMouseLeave={() => setHoverIndex((cur) => (cur === i ? null : cur))}
                    >
                      {ch}
                    </span>
                  );
                })}
              </span>
            );
          })
        : text}
      {/* Portalled (not a plain sibling div) since this component renders
          inline inside <p> elements — a block-level div sibling there would
          be invalid HTML and cause the browser to auto-close the paragraph.
          Dismissal itself is handled entirely by the document capture-phase
          listener above — this is just the visible content, with a ref so
          that listener can tell a tap on the popup apart from one outside
          it. Shows the drilled-into character's own entries once loaded;
          until then (or if nothing's drilled into), shows the whole word. */}
      {shownIndex !== null &&
        popupPos &&
        segments &&
        segments[shownIndex] &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popupRef}
            className="fixed z-50 -translate-x-1/2 animate-dropdown-in"
            style={{ top: popupPos.top, left: popupPos.left }}
          >
            <WordInfoPopup
              segment={drillChar && drillSegments?.[0] ? drillSegments[0] : segments[shownIndex]}
              maxHeight={popupPos.maxHeight}
            />
          </div>,
          document.body
        )}
    </span>
  );
}

// A card's "components" line ("氵 (water), 青 (green; blue)") with each
// component hoverable/tappable, opening the same WordInfoPopup as any other
// character: the card's own component meaning on top, then the full entries
// from the same cached /api/word-lookup as ClickableHanziWord (radical
// variants like 氵 are looked up under the full character they stand for,
// which then shows as 氵 [水] in the header). Deliberately a
// sibling of ClickableHanziWord rather than sharing its state — same popup
// placement and document capture-phase dismissal (see that component for why
// a portalled overlay doesn't work here), but its own marker attribute so
// only one of the two popups is ever open at a time.
export function ComponentsLine({ components }: { components: string }) {
  const parts = useMemo(() => parseComponents(components), [components]);
  const [lookups, setLookups] = useState<Record<string, WordEntry[]>>({});
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [popupPos, setPopupPos] = useState<PopupPos | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLookups({});
    for (const p of parts) {
      if (p.kind !== "component") continue;
      const key = lookupKey(p.char);
      fetchWordSegments(key).then((segments) => {
        if (cancelled || !segments) return;
        setLookups((cur) => ({ ...cur, [key]: segments.length === 1 ? segments[0].entries : [] }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [parts]);

  const shownIndex = openIndex ?? hoverIndex;

  useEffect(() => {
    if (shownIndex === null) return;
    function handleOutsideClick(e: MouseEvent) {
      const target = e.target as Node;
      if (popupRef.current?.contains(target)) return;
      if (target instanceof Element) {
        if (target.closest("[data-component-lookup-target]")) return;
        if (target.closest("[data-word-lookup-target]")) {
          setOpenIndex(null);
          setHoverIndex(null);
          return;
        }
      }
      e.stopPropagation();
      e.preventDefault();
      setOpenIndex(null);
      setHoverIndex(null);
    }
    document.addEventListener("click", handleOutsideClick, true);
    return () => document.removeEventListener("click", handleOutsideClick, true);
  }, [shownIndex]);

  function entriesFor(p: Extract<ComponentPart, { kind: "component" }>) {
    return lookups[lookupKey(p.char)] ?? [];
  }

  function showAt(i: number, kind: "click" | "hover", e: ReactMouseEvent<HTMLElement>) {
    if (kind === "hover" && openIndex !== null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    // 140 = half of WordInfoPopup's w-64 (256px) plus a little slack.
    setPopupPos(popupPlacement(rect, 140));
    if (kind === "hover") {
      setHoverIndex(i);
    } else if (openIndex === i) {
      // On touch a tap also fires mouseenter, so clear the hover too or the
      // popup would stay up after the toggle-off tap.
      setOpenIndex(null);
      setHoverIndex(null);
    } else {
      setOpenIndex(i);
    }
  }

  const shown = shownIndex !== null ? parts[shownIndex] : undefined;
  const shownComponent = shown?.kind === "component" ? shown : null;

  return (
    <span>
      {parts.map((p, i) => {
        if (p.kind === "text") return <span key={i}>{p.text}</span>;
        if (!p.meaning && entriesFor(p).length === 0) return <span key={i}>{p.raw}</span>;
        return (
          <span
            key={i}
            data-component-lookup-target
            className={`cursor-pointer rounded transition-colors ${
              shownIndex === i ? "bg-blue-200 dark:bg-blue-900/60" : ""
            }`}
            onClick={(e) => {
              e.stopPropagation();
              showAt(i, "click", e);
            }}
            onMouseEnter={(e) => showAt(i, "hover", e)}
            onMouseLeave={() => setHoverIndex((cur) => (cur === i ? null : cur))}
          >
            {p.raw}
          </span>
        );
      })}
      {shownComponent &&
        popupPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popupRef}
            className="fixed z-50 -translate-x-1/2 animate-dropdown-in"
            style={{ top: popupPos.top, left: popupPos.left }}
          >
            <WordInfoPopup
              segment={{ word: shownComponent.char, entries: entriesFor(shownComponent) }}
              note={shownComponent.meaning}
              maxHeight={popupPos.maxHeight}
            />
          </div>,
          document.body
        )}
    </span>
  );
}
