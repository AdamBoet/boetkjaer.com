"use client";

import { useState, useRef, useEffect } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";

function Math({ tex, display = false }: { tex: string; display?: boolean }) {
  const html = katex.renderToString(tex, { displayMode: display, throwOnError: false, output: "html" });
  return <span className="block" dangerouslySetInnerHTML={{ __html: html }} />;
}

export default function FormulaInfo() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="text-zinc-600 hover:text-zinc-400 transition-colors text-sm leading-none"
        aria-label="Show difficulty formula"
      >
        ⓘ
      </button>

      {open && (
        <div className="absolute right-0 top-6 z-50 w-96 rounded-2xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-2xl p-5 space-y-5 text-zinc-900 dark:text-zinc-100">

          <p className="text-base font-semibold">Difficulty score</p>

          {/* Main equation */}
          <div className="rounded-xl bg-zinc-100 dark:bg-zinc-800 px-4 py-5 flex justify-center overflow-x-auto">
            <Math display tex="\text{score} = 40f \;+\; 20n \;+\; 40\,s\,(1 - t)^3" />
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">0 is easiest, 100 hardest. It only depends on the card&apos;s own history. Remembering a card lowers its score, forgetting it raises it.</p>

          {/* Variable definitions */}
          <div className="space-y-4 text-sm">
            <div className="space-y-2.5">
              <Math tex="f = \min\left(\dfrac{\text{lapses}}{0.3 \cdot (\text{reviews} + 5)},\; 1\right)" />
              <p className="text-xs text-zinc-500">How often you forget it. About 30% of reviews or more counts in full.</p>
            </div>

            <div className="space-y-2.5">
              <Math tex="n = \min\left(\dfrac{\text{lapses}}{20},\; 1\right)" />
              <p className="text-xs text-zinc-500">How many times you have forgotten it in total.</p>
            </div>

            <div className="space-y-2.5">
              <Math tex="s = 1 - \dfrac{\ln(1 + \text{interval})}{\ln 91}" />
              <p className="text-xs text-zinc-500">How short its interval is. Drops a similar step each time the interval grows, and reaches 0 at 90 days.</p>
            </div>

            <div className="space-y-2.5">
              <Math tex="t = \left(1 - \dfrac{\text{lapses}}{0.25 \cdot (\text{reviews} + 5)}\right) \cdot \dfrac{\text{reviews}}{\text{reviews} + 5}" />
              <p className="text-xs text-zinc-500">Track record: many reviews and few lapses. Forgetting a card you know well only raises its score a little. Never below 0.</p>
            </div>
          </div>

        </div>
      )}
    </div>
  );
}
