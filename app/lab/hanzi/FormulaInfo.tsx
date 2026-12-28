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

          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            0 is memorized, 100 hardest. A card starts at 25, and every grade moves its score on from where it was.
          </p>

          <div className="space-y-4 text-sm">
            <div className="space-y-2.5">
              <Math tex="\text{Easy} = \text{score} \cdot 0.75^{\,w}" />
              <Math tex="\text{Good} = \text{score} \cdot 0.9^{\,w}" />
              <Math tex="\text{Hard} = \text{score} \cdot 0.97^{\,w}" />
              <p className="text-xs text-zinc-500">Remembering lowers the score, Easy about twice as much as Good.</p>
            </div>

            <div className="space-y-2.5">
              <Math tex="w = 0.2 + 0.6 \left(\dfrac{\text{interval}}{30}\right)^{0.7}" />
              <p className="text-xs text-zinc-500">Remembering after a long interval counts more. While relearning a forgotten card, w is 0.2. On a card you never forget, w is up to 3 times as big. Remembering several times in a row makes it grow too, up to 8 times: every Easy doubles it, a Good adds about 10%, a Hard about 4%.</p>
            </div>

            <div className="space-y-2.5">
              <Math tex="\text{Again} = \text{score} + 0.13\,(100 - \text{score})\,(1 - 0.6\,k)" />
              <p className="text-xs text-zinc-500">
                Forgetting raises it. k goes from 0 to 1 for a card with many reviews and few lapses, which raises it by less. Forgetting it again at the next review raises it 1.5 times as much, and after that 2.25 times.
              </p>
            </div>
          </div>

        </div>
      )}
    </div>
  );
}
