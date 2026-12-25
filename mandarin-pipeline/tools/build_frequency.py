"""Builds public/hanzi-frequency.json: the frequency list hanzi cards are
ranked by, read by the site's Hanzi table and by the nightly replenish
(daily_refresh.hanzi_candidates).

Each entry is {"r": rank, "c": character, "p": pinyin, "m": short gloss}.
Ranks are Jun Da's (public/char-frequency.json); traditional-only
characters are left out, so their rank numbers are simply skipped.

Run from mandarin-pipeline/: .venv/bin/python3 tools/build_frequency.py
"""
import json
import os
import subprocess

from pypinyin.contrib.tone_convert import to_tone

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "..", "public", "hanzi-frequency.json")


def main():
    raw = subprocess.run(
        ["node", "hanzi_lookup.js", "--frequency-entries"], cwd=HERE, capture_output=True, text=True, check=True
    ).stdout
    out = []
    for e in json.loads(raw):
        if not e["simplified"]:
            continue
        readings = [p for p in e["pinyin"].replace(" ", "/").split("/") if p]
        pinyin = " / ".join(dict.fromkeys(to_tone(p.replace("u:", "v").lower()) for p in readings))
        meaning = " / ".join(s.strip() for s in e["meaning"].split("/")[:3])
        out.append({"r": e["rank"], "c": e["character"], "p": pinyin, "m": meaning})
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(out)} characters written to {os.path.relpath(OUT)}")


if __name__ == "__main__":
    main()
