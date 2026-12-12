"""
Daily Kokoro-voiced refresh for cards due today, across hsk3_words,
words_phrases (source in random_words/idioms), and hanzi_cards.

Runs locally (via launchd, see com.adam.hanzi-sentence-refresh.plist) since
Kokoro/llama-cpp-python are too heavy to bundle into a Vercel serverless
function (~500MB limit) — see /Users/adam/.claude/plans/radiant-crunching-avalanche.md.

Three tiers do the actual content work, split by what each is capable of —
keep this list in sync with reality, since it's the one place documenting
how they fit together:

1. THIS SCRIPT (local, no research/judgment capability, but the only place
   that can run Kokoro TTS or the local `hanzi` npm/CC-CEDICT corpus):
     - hsk3_words/words_phrases: pinyin (jieba + pypinyin) + audio for
       whatever sentence text is already there (refresh_hsk3,
       refresh_words_phrases) — NOT the sentence text itself (see tier 2).
     - hanzi_cards: daily_words (3 real, frequency-tiered example words via
       tools/hanzi_lookup.js, no generative AI — deliberately mechanical,
       already reliable) + a mechanical first-draft `pronunciation`/`front`/
       `components` for brand-new cards (see tier 3) + all TTS audio.
     - Since 2026-12-12 new HSK cards and screenshot reading are done by the
       tier 2 routine too (Claude looks at the screenshot itself); this run
       just voices them / builds the card. The old Mac-only path (macOS
       Vision OCR + a local Qwen2.5-1.5B model, in replenish_hsk3_new_cards
       and the "pending" branch of process_screenshot_queue) is kept only as
       a manual local fallback and never runs in the cloud.

2. "Mandarin sentences, screenshots & new HSK cards" cloud routine
   (Claude, via the Supabase MCP connector, on the user's subscription — not
   an API call from here), 00:00 UTC: reads pending screenshots (writes
   word/meaning/sentence to screenshot_queue, status 'extracted'), activates
   new HSK cards with their first sentence, and writes fresh sentence +
   translation text for due hsk3_words/words_phrases cards.

3. "Hanzi card authoring review" cloud routine (same mechanism): reviews
   every hanzi_cards row not yet marked `pronunciation_checked_at` — new or
   backlog — and fixes `pronunciation`/`front`/`components` with actual
   research (web search), which this script's mechanical CC-CEDICT parsing
   can't do (see build_pronunciation_and_front's docstring for why).

Usage:
    python3 daily_refresh.py            # process all due cards, all decks
    python3 daily_refresh.py --limit 5  # process at most 5 per deck (smoke test)
"""

import argparse
import hashlib
import json
import os
import random
import shutil
import re
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(__file__))
from supabase_helpers import sb_select, sb_insert, sb_request, upload_media, sweep_orphaned_audio, ENV, _CJK_RE, _SSL_CTX, next_negative_note_id  # noqa: E402

from pypinyin import pinyin, Style
from pypinyin.contrib.tone_convert import to_tone
import jieba
import soundfile as sf
# llama_cpp, kokoro and Apple's Vision/Quartz are imported where they're used:
# the cloud run (GitHub Actions, Linux) never needs them, and on the Mac
# they only load for screenshots / brand-new HSK cards / the Kokoro fallback.

DEFAULT_FACTOR = 2500
MANDARIN_MEDIA_BUCKET = "mandarin-media"

MODEL_PATH = os.path.join(os.path.dirname(__file__), "models", "qwen2.5-1.5b-instruct-q4_k_m.gguf")
ANKI_HANZI_ROOT = os.path.dirname(__file__)

# launchd jobs run with a minimal PATH (no /usr/local/bin), so a bare "node"
# fails with FileNotFoundError there even though it resolves fine in a shell —
# confirmed the cause of repeated screenshot-processing failures overnight.
NODE_BIN = "/usr/local/bin/node" if os.path.exists("/usr/local/bin/node") else (shutil.which("node") or "node")

# Per-deck generation settings, editable from the deck menu's settings gear
# on the site (app/lab/hanzi/FlashcardTab.tsx's DeckSettingsPopover), stored
# in the hanzi_settings table. These are the fallbacks when a deck has no
# row/column value set yet.
DEFAULT_SETTINGS = {
    "word_count": 3,
    "sentence_max_chars": 12,
    "voice": "zm_yunxi",
}


def load_settings() -> dict:
    rows = sb_select("hanzi_settings", "select=deck,word_count,sentence_max_chars,voice,new_cards")
    return {r["deck"]: r for r in rows}


def get_setting(settings: dict, deck: str, field: str):
    value = (settings.get(deck) or {}).get(field)
    return value if value is not None else DEFAULT_SETTINGS[field]


def get_new_cards_target(settings: dict, deck: str) -> int:
    """Unlike word_count/sentence_max_chars/voice, an unset new_cards should
    mean "replenish nothing" (0), not fall back to a guessed default."""
    value = (settings.get(deck) or {}).get("new_cards")
    return value if value is not None else 0


_llm = None
_kokoro = None


def llm():
    global _llm
    if _llm is None:
        from llama_cpp import Llama
        # generate_translation's multi-turn self-correction (see its own
        # comment) can grow a conversation across several retries — 512 was
        # too tight for that: once exceeded, llama.cpp's context-shift
        # recompute on every subsequent call in the process got so slow the
        # whole overnight run silently stalled for hours without ever
        # actually crashing (no error, just near-zero further progress).
        # 2048 comfortably covers the worst case with real headroom to spare.
        _llm = Llama(model_path=MODEL_PATH, n_ctx=2048, verbose=False)
    return _llm


def kokoro_pipeline():
    global _kokoro
    if _kokoro is None:
        from kokoro import KPipeline
        _kokoro = KPipeline(lang_code="z")
    return _kokoro


def sb_update_by(table: str, column: str, value, patch: dict):
    sb_request("PATCH", f"/rest/v1/{table}?{column}=eq.{urllib.parse.quote(str(value))}", body=patch)


# --- Due-date logic (mirrors buildQueue in app/lab/hanzi/FlashcardTab.tsx) --

def due_diff(mod, interval):
    if not mod or not interval:
        return None
    r = datetime.fromtimestamp(mod)
    due_day = datetime(r.year, r.month, r.day) + timedelta(days=interval)
    today = datetime.now()
    today_day = datetime(today.year, today.month, today.day)
    return (due_day - today_day).days


def is_due_today(card: dict) -> bool:
    reps = card.get("reps") or 0
    typ = card.get("type")
    if reps > 0 and typ in (1, 3):
        return True  # learning/relearning — always in scope today
    if reps == 0:
        return False
    dd = due_diff(card.get("mod"), card.get("interval"))
    return dd is not None and dd <= 0


def needs_refresh(card: dict, generated_field: str) -> bool:
    """Only refresh once per actual review cycle — an overdue-but-unreviewed
    card already has a sentence waiting for it and shouldn't get a new one
    just because a day passed without it being reviewed."""
    ts = card.get(generated_field)
    mod = card.get("mod")
    if not ts or not mod:
        return True
    generated = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    last_reviewed = datetime.fromtimestamp(mod, tz=timezone.utc)
    return generated < last_reviewed


# --- Generation --------------------------------------------------------

SENTENCE_WORD_CHECK_ATTEMPTS = 5

_DISAMBIG_SUFFIX_RE = re.compile(r"\s*\([^)]*\)\s*$")


def _strip_disambiguation(word: str) -> str:
    """Some words_phrases entries bake a disambiguation suffix into the
    word itself (e.g. "花 (verb)", "部 (m.w)") to distinguish senses that
    share a spelling. That suffix is a display label, not literal text a
    real Chinese sentence could ever contain — generate_sentence()'s word-
    presence check needs the bare word only."""
    return _DISAMBIG_SUFFIX_RE.sub("", word).strip()


def _word_present(word: str, sentence: str) -> bool:
    if word in sentence:
        return True
    if 2 <= len(word) <= 3:
        # Separable verb-object words (离合词) like 打喷嚏 (打+喷嚏), 打电话
        # (打+电话), 洗澡 (洗+澡), 睡觉 (睡+觉) naturally split with an
        # aspect/measure particle inserted between the verb and object in
        # real usage (e.g. 打了个喷嚏), so a strict contiguous-substring
        # check rejects genuinely correct sentences for this whole class of
        # words every time. Try every split point (verb may be 1 or 2
        # characters) with a short gap for the inserted particle.
        for i in range(1, len(word)):
            pattern = re.escape(word[:i]) + r".{1,3}" + re.escape(word[i:])
            if re.search(pattern, sentence):
                return True
    return False


_LATIN_RE = re.compile(r"[a-zA-Z]")


def _echoes_meaning(sentence: str) -> bool:
    """_word_present() only checks that the target word shows up — it can't
    tell a real sentence from the model gluing the word onto its own raw
    English meaning gloss instead of writing one (e.g. 输入's meaning
    "input; enter; import" reproduced verbatim as
    '输入"input"; enter; import。'), which trivially passes the word check
    while being nonsense. A real Chinese sentence is overwhelmingly CJK
    characters; a gloss dump is overwhelmingly Latin letters. A legitimate
    loanword (APP, GPS) only ever accounts for a small slice of a real
    sentence's length, so this only trips on a near-total echo."""
    letters = _LATIN_RE.findall(sentence)
    return len(letters) > 6 and len(letters) > len(sentence) * 0.3


# A short, concrete difficulty nudge per HSK_LEVEL_ORDER value — kept
# brief since this small local model already struggles to reliably follow
# even the base "must include the word" instruction (see the correction
# loop below), so an elaborate difficulty description would likely just
# get ignored rather than followed.
LEVEL_DIFFICULTY_HINT = {
    "hsk1": "非常简单，只用最基础的词汇和最简单的主谓宾句型",
    "hsk2": "简单，用基础词汇和简单句型",
    "hsk3": "中等偏简单，可以用一些日常连接词（因为、所以、但是等）",
    "hsk4": "中等难度，可以用较丰富的词汇和从句结构",
    "hsk5": "较难，尽量用更书面、更精确的词汇和复杂一点的句型",
    "hsk6": "困难，尽量用高级词汇和复杂句型，接近母语者日常表达水平",
    "hsk7-9": "非常困难，用高级、精确、地道的词汇和复杂句型，接近母语者书面表达水平",
}


def generate_sentence(
    word: str,
    meaning: str,
    max_chars: int = DEFAULT_SETTINGS["sentence_max_chars"],
    level: str | None = None,
    richer: bool = False,
) -> str:
    prompt = (
        f"请用一个简短自然的中文句子造句，句子中必须逐字包含\"{word}\"这{len(word)}个字，"
        f"不能用意思相近的其他词代替。"
        f"它的意思是：{meaning}。句子要尽量简短，不超过{max_chars}个汉字（不算标点）。"
    )
    hint = LEVEL_DIFFICULTY_HINT.get(level) if level else None
    if hint:
        prompt += f"句子难度应大致符合：{hint}。字数上限不变，用词的难度换取句子的难度。"
    elif richer:
        prompt += "句子可以比最简单、最平淡的示例句稍微丰富一些，不要过于平淡。"
    prompt += "只输出这句话，不要输出拼音、翻译或其他解释。"
    # The prompt already says "must include {word}", but this small model
    # doesn't reliably follow that — it sometimes substitutes a related word
    # instead (e.g. 赞叹 for 赞美, 驼队 for 骆驼) or just writes an example OF
    # the meaning without ever using the target word itself (e.g. writing an
    # actual idiom for the word 成语, or naming a pet for the word 昵称,
    # instead of using the words "成语"/"昵称"). Some words are a genuine
    # sticky trap here too (赞美 substituting 赞叹) — same pattern as the
    # translation echo bug, where blind regeneration didn't help but
    # multi-turn correction (showing the model its own non-compliant output
    # as a real conversation turn) did, so use that here too. The correction
    # stays in Chinese (unlike an earlier English-language version of this
    # message) to match the rest of the conversation, and names the exact
    # substitution the model made rather than a generic "that's wrong".
    messages: list[dict] = [{"role": "user", "content": prompt}]
    sentence = ""
    for attempt in range(SENTENCE_WORD_CHECK_ATTEMPTS):
        out = llm().create_chat_completion(
            messages=messages,
            max_tokens=max(20, max_chars * 3),
            temperature=0.8,
            repeat_penalty=1.3,
        )
        sentence = out["choices"][0]["message"]["content"].strip()
        if _word_present(word, sentence) and not _echoes_meaning(sentence):
            return sentence
        messages.append({"role": "assistant", "content": sentence})
        if not _word_present(word, sentence):
            correction = (
                f"你写的是\"{sentence}\"——这句话里没有\"{word}\"这{len(word)}个字，你用了别的词代替。"
                f"请重新写一句话，句子中必须一字不差地包含\"{word}\"，不要用同义词或相近的词。"
            )
        else:
            correction = (
                f"你写的是\"{sentence}\"——你只是把这个词的英文意思抄了一遍，不是一句真正的中文句子。"
                f"请写一句自然的中文句子，句子中包含\"{word}\"，不要出现任何英文单词、引号或分号。"
            )
        messages.append({"role": "user", "content": correction})
    raise ValueError(f"sentence never included the word {word!r} after {SENTENCE_WORD_CHECK_ATTEMPTS} attempts: {sentence!r}")


TRANSLATION_REPAIR_ATTEMPTS = 5


def generate_translation(sentence: str, word: str | None = None, meaning: str | None = None) -> str:
    # A small model can drift on the one word that actually matters most —
    # e.g. translating 轻视 (contempt/to scorn) as "treats... lightly"
    # instead of anything conveying disdain. Anchoring the translation to
    # the word's already-known meaning keeps it from re-guessing that part.
    hint = f" The word \"{word}\" means \"{meaning}\" — make sure the translation reflects that." if word and meaning else ""
    prompt = f"Translate this Chinese sentence into natural, simple English.{hint} Output only the translation, nothing else.\n\n{sentence}"

    # Some sentences (often formulaic/idiom-shaped ones, e.g. "X是Y的必经之路")
    # send the small local model into a degenerate mode where it just echoes
    # the Chinese back instead of translating — and resending the identical
    # prompt reliably reproduces the identical failure (measured: 5/5
    # identical outputs at this temperature). Regenerating a whole new
    # sentence to dodge this throws away a perfectly good sentence and just
    # gambles on a different one. Pointing out the mistake in a follow-up
    # turn instead — showing the model its own bad output as a real
    # conversation turn — reliably breaks the loop within 1-2 extra turns
    # (measured: 0/15 failures on a known trap word, vs. 9/15 when the same
    # correction was embedded in a fresh single-turn prompt instead of an
    # actual multi-turn exchange — the model needs to see it "said" the bad
    # output, not just be told about it). This is why llm() needs generous
    # n_ctx: a real multi-turn conversation across several retries needs
    # the headroom, or it silently stalls the entire run (see n_ctx comment).
    messages: list[dict] = [{"role": "user", "content": prompt}]
    translation = ""
    for attempt in range(TRANSLATION_REPAIR_ATTEMPTS):
        out = llm().create_chat_completion(
            messages=messages,
            max_tokens=60,
            temperature=0.3,
            repeat_penalty=1.3,
        )
        translation = out["choices"][0]["message"]["content"].strip()
        if not _CJK_RE.search(translation):
            return translation
        messages.append({"role": "assistant", "content": translation})
        messages.append({
            "role": "user",
            "content": "That is wrong — you just repeated the original Chinese sentence instead of translating it. Write the English translation only, with no Chinese characters at all.",
        })
    raise ValueError(f"translation still contains Chinese after {TRANSLATION_REPAIR_ATTEMPTS} attempts: {translation!r}")


# pypinyin's phrase dictionary bakes in the spoken tone change (tone sandhi)
# for 一 and 不 — 一见钟情 comes out "yí jiàn", 大吃一惊 "yì jīng". The decks
# use dictionary (citation) tones instead, matching the lookup tool and
# CC-CEDICT, so those two characters are always forced back to yī / bù.
CITATION_TONES = {"一": "yī", "不": "bù"}


def _syllables(text: str) -> list[str]:
    syllables = [s[0] for s in pinyin(text, style=Style.TONE)]
    if len(syllables) == len(text):  # one syllable per character
        syllables = [CITATION_TONES.get(ch, py) for ch, py in zip(text, syllables)]
    return syllables


def _jieba_pinyin(text: str) -> str:
    words = jieba.lcut(text)
    parts = []
    for w in words:
        parts.append("".join(_syllables(w)))
    return " ".join(parts)


def generate_pinyin(sentence: str) -> str:
    """Word-grouped, capitalized pinyin matching the existing convention on
    these decks (e.g. "Tā xǐhuan kànshū.") rather than per-syllable output."""
    text = _jieba_pinyin(sentence)
    return text[:1].upper() + text[1:] if text else text


def generate_word_pinyin(word: str) -> str:
    """Word-level pinyin: every syllable space-separated (prompt.md's own
    spec for this field, e.g. "jiāo huàn shēng"), unlike sentence-level
    generate_pinyin which groups syllables by jieba word boundaries (e.g.
    "xǐhuan" for 喜欢). Deliberately does NOT reuse _jieba_pinyin — jieba
    often treats a short word as a single token, which collapsed multi-
    syllable words into one unspaced blob (e.g. "bèngdí" for 蹦迪,
    "nàishuǐxìng" for 耐水性), contradicting the documented convention."""
    return " ".join(_syllables(word))


# --- Voice: ElevenLabs first, Kokoro as fallback ---------------------------
#
# Kokoro (local) mangles tones on single characters and short words, so all
# audio is voiced by ElevenLabs v4 with two native Mandarin voices, mixed:
# each clip's voice is picked from a hash of its text, so the same word is
# always the same voice. Short texts (characters, words) are cached on disk
# and reused, so a word costs credits once; sentences are new nightly and
# aren't cached. Any ElevenLabs failure (network, bad key, credits running
# out) falls back to Kokoro for that clip — a card is never left silent.
# The key lives in "../api keys/.env.local" (ELEVENLABS_API_KEY), outside git.

ELEVEN_MODEL = "eleven_v4"
ELEVEN_VOICES = ["4VZIsMPtgggwNg7OXbPY", "APSIkVZudNbPAwyPoeVO"]  # James Gao (m), Sage (f)
ELEVEN_CACHE_DIR = os.path.join(os.path.dirname(__file__), "tts-cache")
ELEVEN_CACHE_MAX_CHARS = 8  # characters and words; sentences change nightly
ELEVEN_MIN_CREDITS = 2000   # leave this much of the month for other uses (subtitles)
_eleven_state = {"disabled": None, "remaining": None, "used": 0}


def _eleven_key() -> str | None:
    if ENV.get("ELEVENLABS_API_KEY"):  # GitHub Actions secret (trimmed in supabase_helpers)
        return ENV["ELEVENLABS_API_KEY"]
    from supabase_helpers import load_env
    return load_env(os.path.join(os.path.dirname(__file__), "..", "api keys", ".env.local")).get("ELEVENLABS_API_KEY")


def eleven_voice_for(text: str) -> str:
    return ELEVEN_VOICES[int(hashlib.md5(text.encode()).hexdigest(), 16) % len(ELEVEN_VOICES)]


def _eleven_request(path: str, key: str, body: dict | None = None):
    req = urllib.request.Request(
        f"https://api.elevenlabs.io{path}",
        data=json.dumps(body).encode() if body is not None else None,
        headers={"xi-api-key": key, "Content-Type": "application/json"},
    )
    return urllib.request.urlopen(req, context=_SSL_CTX, timeout=60)


def _eleven_available(key: str | None, text: str) -> bool:
    if _eleven_state["disabled"]:
        return False
    if not key:
        _eleven_state["disabled"] = "no ELEVENLABS_API_KEY"
        return False
    if _eleven_state["remaining"] is None:
        try:
            with _eleven_request("/v1/user/subscription", key) as r:
                sub = json.load(r)
        except Exception as e:  # bad key, no network: Kokoro for the whole run
            _eleven_state["disabled"] = f"{type(e).__name__}: {e}"
            return False
        _eleven_state["remaining"] = sub["character_limit"] - sub["character_count"]
    if _eleven_state["remaining"] - _eleven_state["used"] - len(text) < ELEVEN_MIN_CREDITS:
        _eleven_state["disabled"] = "monthly credits nearly used up"
        return False
    return True


def synthesize_eleven(text: str, voice_id: str):
    """24 kHz float32 samples (same format as Kokoro), or raises."""
    import numpy as np

    cache_path = None
    if len(text) <= ELEVEN_CACHE_MAX_CHARS:
        digest = hashlib.sha1(f"{ELEVEN_MODEL}|{voice_id}|{text}".encode()).hexdigest()
        cache_path = os.path.join(ELEVEN_CACHE_DIR, f"{digest}.npy")
        if os.path.exists(cache_path):
            return np.load(cache_path).astype(np.float32) / 32767
    key = _eleven_key()
    if not _eleven_available(key, text):
        raise RuntimeError(f"ElevenLabs unavailable: {_eleven_state['disabled']}")
    last_error = None
    for attempt in range(3):
        try:
            with _eleven_request(
                f"/v1/text-to-speech/{voice_id}?output_format=pcm_24000", key,
                {"text": text, "model_id": ELEVEN_MODEL, "language_code": "zh"},
            ) as r:
                pcm = np.frombuffer(r.read(), dtype="<i2")
            break
        except urllib.error.HTTPError as e:
            last_error = e
            if e.code in (401, 402, 403):  # bad key, plan or quota: stop trying this run
                _eleven_state["disabled"] = f"HTTP {e.code}"
                raise
            if e.code not in (429, 500, 502, 503, 504):
                raise
            time.sleep(2 * (attempt + 1))
    else:
        raise last_error
    if len(pcm) == 0:
        raise RuntimeError(f"ElevenLabs returned no audio for {text!r}")
    _eleven_state["used"] += len(text)
    if cache_path:
        os.makedirs(ELEVEN_CACHE_DIR, exist_ok=True)
        np.save(cache_path, pcm)
    return pcm.astype(np.float32) / 32767


# Set by --cloud: no Kokoro there, so a failed clip fails its card (which
# keeps its old audio and is retried next night) instead of falling back.
CLOUD = False


def synthesize(text: str, voice: str = DEFAULT_SETTINGS["voice"], speed: float = 1.0, eleven_voice: str | None = None):
    """`voice`/`speed` are Kokoro's and only matter on the fallback path."""
    try:
        return synthesize_eleven(text, eleven_voice or eleven_voice_for(text))
    except Exception as e:
        if CLOUD:
            raise
        if not _eleven_state.get("warned"):
            print(f"  (ElevenLabs failed, using Kokoro: {type(e).__name__}: {e})")
            _eleven_state["warned"] = True
    for _gs, _ps, audio in kokoro_pipeline()(text, voice=voice, speed=speed):
        return audio
    raise RuntimeError(f"Kokoro produced no audio for: {text!r}")


def upload_audio(samples, path_prefix: str, key: str) -> str:
    # MP3, not WAV: raw 24kHz WAV was ~130KB per clip and, regenerated
    # nightly, pushed the bucket past the Supabase free-plan storage quota.
    # A shared fixed tmp path breaks if two runs overlap (e.g. a manual test
    # while the launchd job is also active) — each call gets its own file.
    tmp_mp3 = tempfile.mktemp(suffix=".mp3")
    try:
        # compression_level 0.6 = 64kbps CBR, clean for mono speech; the
        # libsndfile default is VBR at ~13kbps, audibly lossy.
        sf.write(tmp_mp3, samples, 24000, format="MP3", subtype="MPEG_LAYER_III",
                 bitrate_mode="CONSTANT", compression_level=0.6)
        with open(tmp_mp3, "rb") as f:
            data = f.read()
    finally:
        if os.path.exists(tmp_mp3):
            os.unlink(tmp_mp3)
    # Supabase Storage keys must be ASCII — hash non-ASCII keys (e.g. a
    # Chinese word, for tables with no numeric id to key off of) rather
    # than relying on percent-encoding, which Storage still rejects.
    safe_key = key if key.isascii() else hashlib.md5(key.encode()).hexdigest()[:16]
    path = f"{path_prefix}/{safe_key}-{int(time.time())}.mp3"
    return upload_media(data, "audio/mpeg", path)


def trim_silence(audio, threshold: float = 0.01):
    """Kokoro pads each clip with its own silence (~0.4s leading, ~1s
    trailing, observed) — trimming it lets us control the actual gap
    between clips ourselves instead of stacking on top of Kokoro's padding
    plus our own, which is how a 0.3s pause turned into ~2s in practice."""
    import numpy as np

    nonsilent = np.where(np.abs(audio) > threshold)[0]
    if len(nonsilent) == 0:
        return audio
    return audio[nonsilent[0] : nonsilent[-1] + 1]


def concat_with_pauses(texts: list[str], voice: str = DEFAULT_SETTINGS["voice"], speeds: list[float] | None = None,
                       voice_key: str | None = None):
    """The whole clip is one ElevenLabs voice: one voice per card, chosen
    from `voice_key` (the card's key) or else the first text."""
    import numpy as np

    pause = np.zeros(int(24000 * 0.75), dtype=np.float32)
    parts = []
    clip_voice = eleven_voice_for(voice_key or texts[0]) if texts else None
    for i, text in enumerate(texts):
        if i > 0:
            parts.append(pause)
        speed = speeds[i] if speeds else 1.0
        parts.append(trim_silence(synthesize(text, voice, speed, eleven_voice=clip_voice)))
    return np.concatenate(parts)


def spoken_word(word: str) -> str:
    """The part of a card's word that should actually be voiced. A word can
    carry a study annotation in parentheses — "部 (m.w)", "花 (verb)" — that
    is essential on the card but must not be read aloud (Kokoro spells out
    "m.w"). Falls back to the original if stripping would leave nothing."""
    stripped = re.sub(r"\s*[(（][^)）]*[)）]", "", word).strip()
    return stripped or word


def generate_audio_url(word: str, sentence: str, path_prefix: str, key: str, voice: str = DEFAULT_SETTINGS["voice"]) -> str:
    """One clip: the word on its own, a pause, then the full sentence —
    replaces reliance on the old (non-Kokoro) word-only pronunciation audio,
    so a single "play" gives a consistent voice for both. Kokoro rushes a
    word spoken in isolation compared to its natural pace inside a full
    sentence, so the standalone word is slowed down slightly to compensate.
    0.9 is a measured floor — anything below it (tested 0.8, 0.85) makes
    Kokoro stutter the first syllable of a short word (e.g. "zh-zhaopin")."""
    return upload_audio(concat_with_pauses([spoken_word(word), sentence], voice, speeds=[0.9, 1.0]), path_prefix, key)


# ElevenLabs gets characters only (pinyin input mispronounces more), so a
# heteronym in a word is a guess: it read 薄片 as bópiàn, not báopiàn. For
# the spoken text only, the card's character is swapped for its most common
# single-reading homophone (薄 báo -> 雹), which the model can't misread.
_homophone_cache: dict[str, str | None] = {}
_char_freq: dict[str, int] | None = None


def _readings_of(ch: str) -> list[str]:
    from pypinyin import Style, pinyin
    return [r.replace("ü", "v") for r in pinyin(ch, style=Style.TONE3, heteronym=True, neutral_tone_with_five=True)[0]]


def _is_common_char(ch: str) -> bool:
    """GB2312 level 1: the 3,755 standard common characters."""
    try:
        b = ch.encode("gb2312")
    except UnicodeEncodeError:
        return False
    return len(b) == 2 and 0xB0 <= b[0] <= 0xD7


def _single_reading_homophone(reading: str) -> str | None:
    """Most frequent character whose only reading is `reading` (e.g. "bao2")."""
    global _char_freq
    reading = reading.lower().replace("ü", "v").replace("u:", "v")
    if reading in _homophone_cache:
        return _homophone_cache[reading]
    if _char_freq is None:
        import jieba
        _char_freq = {}
        with open(os.path.join(os.path.dirname(jieba.__file__), "dict.txt"), encoding="utf-8") as f:
            for line in f:
                parts = line.split()
                if len(parts) >= 2 and len(parts[0]) == 1 and "\u4e00" <= parts[0] <= "\u9fff":
                    _char_freq[parts[0]] = int(parts[1])
    best = None
    for ch, freq in sorted(_char_freq.items(), key=lambda kv: -kv[1]):
        if _is_common_char(ch) and _readings_of(ch) == [reading]:
            best = ch
            break
    _homophone_cache[reading] = best
    return best


def speakable_word(word: str, char: str, reading: str) -> str:
    """`word` as text for the TTS, with `char` pinned to `reading`."""
    if char not in word or not re.match(r"^[a-zv]+[1-4]$", reading or ""):
        return word
    if len(set(_readings_of(char))) < 2:
        return word
    sub = _single_reading_homophone(reading)
    return word.replace(char, sub) if sub else word


def generate_word_list_audio(words: list[str], path_prefix: str, key: str, voice: str = DEFAULT_SETTINGS["voice"]) -> str:
    """One clip narrating each example word in sequence, pausing between."""
    return upload_audio(concat_with_pauses(words, voice, voice_key=f"{path_prefix}/{key}"), path_prefix, key)


MAX_ATTEMPTS = 5


def log_failure(table: str, key: str, error: Exception, attempts: int):
    try:
        sb_request("POST", "/rest/v1/generation_failures", body={
            "table_name": table,
            "item_key": key,
            "error": f"{type(error).__name__}: {error}",
            "attempts": attempts,
        })
    except Exception as e:
        print(f"  (failed to log failure record: {e})")


def with_retries(fn, label: str, table: str | None = None, key: str | None = None):
    """Retries a single card's generation in-place before giving up — most
    failures seen so far (e.g. a transient temp-file/network hiccup, or the
    small local model echoing Chinese back instead of translating on
    certain idiom-shaped sentences) succeed on a later try with a freshly
    generated sentence, so there's no reason to make the card wait for
    tomorrow's run if it would've worked a moment later."""
    last_error = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            fn()
            return True
        except Exception as e:
            last_error = e
            if attempt < MAX_ATTEMPTS:
                print(f"  {label}: attempt {attempt} failed ({type(e).__name__}: {e}), retrying...")
                time.sleep(2)
    print(f"  {label}: FAILED after {MAX_ATTEMPTS} attempts ({type(last_error).__name__}: {last_error})")
    if table and key:
        log_failure(table, key, last_error, MAX_ATTEMPTS)
    return False


# --- Per-deck refresh ----------------------------------------------------

def sb_select_all(table: str, query: str, page_size: int = 1000) -> list:
    """PostgREST caps a single select() at 1000 rows by default — hsk3_words
    has ~10,900, so a plain sb_select silently truncates and undercounts due
    cards. Page through with limit/offset, same fix as the Next.js side's
    fetchAllHsk3Words() in app/lab/hanzi/fetch-mandarin-data.ts."""
    rows = []
    offset = 0
    while True:
        page = sb_select(table, f"{query}&limit={page_size}&offset={offset}")
        rows.extend(page)
        if len(page) < page_size:
            break
        offset += page_size
    return rows


def refresh_hsk3(limit=None, settings=None):
    """Sentence *text* now comes from a Claude scheduled task (see
    app/api/mandarin/sentences-due + write-sentence) instead of the local
    1.5B model — this step only fills in pinyin + audio for whatever
    sentence text is already there, whenever it's newer than the audio.
    (Not used for replenish_hsk3_new_cards's initial sentence on a brand
    new card — that's low-volume and still needs something immediately,
    so it keeps using the local model.)"""
    settings = settings if settings is not None else load_settings()
    voice = get_setting(settings, "hsk3", "voice")
    cards = sb_select_all(
        "hsk3_words",
        "select=word,known,sentence,mod,interval,reps,type,sentence_generated_at,sentence_audio_generated_at",
    )
    due_today_count = sum(1 for c in cards if is_due_today(c))
    # Gated by is_due_today the same as the old text-generation step was —
    # without it, the first run after this migration tries to backfill
    # audio for every card that's ever lacked it (hundreds), not just
    # tonight's due cards. Anything not due today just waits its turn,
    # same pacing the pipeline always had.
    pending_audio = [
        c for c in cards
        # New cards (known, never reviewed) get their first sentence from the
        # Claude routine, which picks them too — voice them right away.
        if (is_due_today(c) or (c.get("known") and not c.get("reps")))
        and c.get("sentence")
        and (
            not c.get("sentence_audio_generated_at")
            or (c.get("sentence_generated_at") and c["sentence_audio_generated_at"] < c["sentence_generated_at"])
        )
    ]
    if limit is not None:
        pending_audio = pending_audio[:limit]
    print(f"hsk3_words: {due_today_count} due today, {len(pending_audio)} sentence(s) need audio.")
    ok = failed = 0
    for card in pending_audio:
        word = card["word"]
        sentence = card["sentence"]

        def do_it(word=word, sentence=sentence):
            sb_update_by("hsk3_words", "word", word, {
                "sentence_pinyin": generate_pinyin(sentence),
                "sentence_audio_url": generate_audio_url(word, sentence, "hsk3-sentence-audio", word, voice),
                "sentence_audio_generated_at": datetime.now(timezone.utc).isoformat(),
            })

        if with_retries(do_it, word, "hsk3_words", word):
            print(f"  {word}: {sentence}")
            ok += 1
        else:
            failed += 1
    return ok, failed, due_today_count


def refresh_words_phrases(limit=None, settings=None):
    """Same split as refresh_hsk3 — text comes from the Claude scheduled
    task now, this only generates pinyin + audio for it."""
    settings = settings if settings is not None else load_settings()
    cards = sb_select_all(
        "words_phrases",
        "select=note_id,word,source,mod,interval,reps,type,example,example_generated_at,example_audio_generated_at"
        "&source=in.(random_words,idioms)",
    )
    due_today_count = sum(1 for c in cards if is_due_today(c))
    pending_audio = [
        c for c in cards
        if is_due_today(c)
        and c.get("example")
        and (
            not c.get("example_audio_generated_at")
            or (c.get("example_generated_at") and c["example_audio_generated_at"] < c["example_generated_at"])
        )
    ]
    if limit is not None:
        pending_audio = pending_audio[:limit]
    print(f"words_phrases: {due_today_count} due today, {len(pending_audio)} example(s) need audio.")
    ok = failed = 0
    for card in pending_audio:
        word = card["word"]
        note_id = card["note_id"]
        sentence = card["example"]
        # random_words and idioms are two distinct decks in the settings UI
        # even though they share this one table — each keeps its own voice.
        voice = get_setting(settings, card["source"], "voice")

        def do_it(word=word, note_id=note_id, sentence=sentence, voice=voice):
            sb_update_by("words_phrases", "note_id", note_id, {
                "example_pinyin": generate_pinyin(sentence),
                "example_audio_url": generate_audio_url(word, sentence, "wordphrase-sentence-audio", str(note_id), voice),
                "example_audio_generated_at": datetime.now(timezone.utc).isoformat(),
            })

        if with_retries(do_it, word, "words_phrases", str(note_id)):
            print(f"  {word}: {sentence}")
            ok += 1
        else:
            failed += 1
    return ok, failed, due_today_count


def parse_readings(pronunciation: str) -> list[str]:
    """The card's own `pronunciation` field (e.g. "dōu, dou1 / dū, du1") is
    the human-curated set of readings actually worth studying — already
    excluding rare senses like a surname reading, unlike the raw `hanzi` npm
    data's full pinyin list. Returns the tone-number form of each reading
    (e.g. ["dou1", "du1"]), in the field's own order."""
    return [g.split(",")[-1].strip().lower() for g in pronunciation.split(" / ") if g.strip()]


def spoken_example_words(char: str, pronunciation: str, groups) -> list[str]:
    """The example words as the TTS should get them: group i holds words for
    the card's i-th reading, so each word's reading of `char` is known."""
    readings = parse_readings(pronunciation)
    # Only a card with 2+ readings: there the word's reading is the point,
    # and a single-reading card's words already sound natural.
    multi = len(readings) > 1 and len(groups) == len(readings)
    return [speakable_word(w, char, readings[i]) if multi else w
            for i, group in enumerate(groups) for w, _ in group]


# CC-CEDICT tags register/rarity directly in the definition text, the same
# way it tags proper nouns via capitalized pinyin — e.g. 都督's definition is
# "(army) commander-in-chief (archaic)/...". It also marks a purely secondary
# reading as a cross-reference to the "real" entry with no content of its
# own — either "see X[Y]" (e.g. 熟's shou2: "see 熟[shu2]") or "(archaic
# |old )?variant of X[Y]" (e.g. 女's ru3: "archaic variant of 汝[ru3]") —
# shú/nǚ are the actual common readings in both cases. The [Y] pinyin is
# sometimes missing (e.g. 赞: "variant of 贊|赞"), so it's optional. Shared by both
# pick_example_words (filtering candidate example words) and
# build_pronunciation_and_front (filtering readings).
_RARITY_MARKERS = ("(archaic)", "(dialect)", "(literary)", "(old)", "old term for", "old name for")
_CROSS_REF_RE = re.compile(r"(?:^see |\bvariant of )\S+(?:\[[^\]]+\])?$")


def _is_rare_sense(sense: str) -> bool:
    sense = sense.strip()
    if any(marker in sense for marker in _RARITY_MARKERS):
        return True
    return bool(_CROSS_REF_RE.search(sense))


def _is_rare_definition(definition: str) -> bool:
    return any(_is_rare_sense(sense) for sense in definition.split("/"))


# Known CC-CEDICT pinyin errors in example words. A wrong reading files the
# word under the wrong reading group — 文化圈 is listed as "wen2 hua4 juan4",
# which put "cultural camp" next to 圈's juàn (animal pen).
_WORD_PINYIN_FIXES = {
    "文化圈": "wen2 hua4 quan1",
}

# Shown in place of a reading's word group when that reading has no example
# words, so daily_words keeps one " / " group per reading.
_NO_WORDS_PLACEHOLDER = "—"


# --- Readings from learned words ------------------------------------------
#
# A hanzi card's readings are the ones Adam has actually met: a reading is on
# the card when a word he has studied (hsk3_words known AND reps>0, or any
# studied words_phrases row) uses it. New cards are created with only those
# readings (or the single most common one, if none); every night,
# sync_learned_readings adds a reading to an existing card as soon as a newly
# studied word uses it (e.g. 薄 gains bó once 薄弱 has been reviewed).
# Readings are never removed automatically. A reading removed by hand goes
# into hanzi_cards.removed_readings and is never re-added. The same index
# feeds pick_example_words, so a card's example words prefer words he knows.

def _tone_marked_to_numbered(syllable: str) -> str:
    """'báo' -> 'bao2', 'nǚ' -> 'nv3', 'a' -> 'a5' (the card's own format)."""
    tone = 5
    base = []
    for ch in unicodedata.normalize("NFD", syllable.lower()):
        if ch in _TONE_COMBINING:
            tone = _TONE_COMBINING[ch]
        elif ch == "̈":  # diaeresis: ü
            if base and base[-1] == "u":
                base[-1] = "v"
        elif "a" <= ch <= "z":
            base.append(ch)
    return "".join(base) + str(tone)


_TONE_COMBINING = {"̄": 1, "́": 2, "̌": 3, "̀": 4}


def _norm_pinyin(text: str) -> str:
    """Lowercase, no spaces/apostrophes, NFC. hsk3_words marks tone sandhi
    with stacked marks (一定 "yī̄dìng", 洗手间 "xị̌shǒujiān"): drop the
    dot-below and keep only the first tone mark on a letter."""
    out = []
    for ch in unicodedata.normalize("NFD", text.lower()):
        if ch == "\u0323":
            continue
        if ch in _TONE_COMBINING and out and out[-1] in _TONE_COMBINING:
            continue
        out.append(ch)
    return re.sub(r"[\s'’·\-]", "", unicodedata.normalize("NFC", "".join(out)))


def _reading_key(reading: str) -> str:
    """Cards spell ü as both "u" (女 nu3) and "v" (绿 lv4); compare without it."""
    return reading.replace("v", "u")


def _strip_tone_marks(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", text) if not unicodedata.combining(c))


def _short_meaning(meaning: str) -> str:
    meaning = re.sub(r"\s*\([^)]*\)", "", meaning or "").strip()
    return re.split(r"[;,，；]", meaning)[0].strip()


def build_learned_reading_index() -> dict[str, dict[str, list[tuple[str, str]]]]:
    """{character: {numbered reading: [(word, meaning), ...]}} over every word
    Adam has studied. hsk3_words pinyin has no spaces ("bóruò") and
    words_phrases has ("bó ruò"), so each word's pinyin is split into
    syllables using pypinyin's own per-character syllables as a length guide;
    a word whose pinyin doesn't line up with pypinyin's (toneless) is skipped
    rather than guessed. Skipped on purpose:
      - 一 and 不 inside words: HSK writes their tone-changed form (一定
        yídìng), which isn't a separate reading.
      - an unstressed syllable inside a word (学生 xuésheng): not a reading.
      - a one-character entry listing one syllable in several tones (啊 "ā,
        á, ǎ, à, a", 啦 "la, lā, lá"): an interjection whose tone follows the
        emotion, not separate readings."""
    rows = [
        (w["word"], w.get("pinyin") or "", w.get("meaning") or "")
        for w in sb_select_all("hsk3_words", "select=word,pinyin,meaning&known=eq.true&reps=gt.0")
    ]
    rows += [
        (w["word"], w.get("pinyin") or "", w.get("meaning") or "")
        for w in sb_select_all("words_phrases", "select=word,pinyin,meaning&reps=gt.0")
    ]
    index: dict[str, dict[str, list[tuple[str, str]]]] = {}

    def add(char: str, reading: str, word: str, meaning: str):
        words = index.setdefault(char, {}).setdefault(reading, [])
        if all(w != word for w, _ in words):
            words.append((word, _short_meaning(meaning)))

    for word, word_pinyin, meaning in rows:
        if not word or not word_pinyin:
            continue
        if len(word) == 1:
            variants = [_norm_pinyin(v) for v in word_pinyin.split(",") if v.strip()]
            if len(variants) > 1 and len({_strip_tone_marks(v) for v in variants}) == 1:
                continue  # interjection like 啊
            for v in variants:
                add(word, _tone_marked_to_numbered(v), word, meaning)
            continue
        target = _norm_pinyin(word_pinyin)
        guide = [_norm_pinyin(p[0]) for p in pinyin(word, style=Style.TONE, errors=lambda x: list(x))]
        if len(guide) != len(word) or _strip_tone_marks("".join(guide)) != _strip_tone_marks(target):
            continue
        syllables, pos = [], 0
        for g in guide:
            syllables.append(target[pos:pos + len(g)])
            pos += len(g)
        if any(_strip_tone_marks(x) != _strip_tone_marks(g) for x, g in zip(syllables, guide)):
            continue
        for char, syllable in zip(word, syllables):
            if char in "一不" or not _CJK_RE.fullmatch(char) or syllable == _strip_tone_marks(syllable):
                continue
            add(char, _tone_marked_to_numbered(syllable), word, meaning)
    return index


_learned_index_cache: dict | None = None


def learned_index() -> dict[str, dict[str, list[tuple[str, str]]]]:
    """build_learned_reading_index, built once per run (studied words don't
    change during the nightly run)."""
    global _learned_index_cache
    if _learned_index_cache is None:
        _learned_index_cache = build_learned_reading_index()
    return _learned_index_cache


def most_common_reading(character: str) -> str:
    return _tone_marked_to_numbered(pinyin(character, style=Style.TONE)[0][0])


def filter_to_learned_readings(character: str, pronunciation: str, front: str,
                               learned: dict[str, list[tuple[str, str]]]) -> tuple[str, str]:
    """For a brand-new card: keep the readings a studied word uses, plus
    neutral-tone readings (grammar particles like 地 de). If that leaves
    nothing, keep only the character's most common reading."""
    pron_groups = [g.strip() for g in pronunciation.split(" / ") if g.strip()]
    front_groups = [g.strip() for g in front.split(" / ")]
    if len(front_groups) != len(pron_groups):
        return pronunciation, front  # can't tell which gloss is which; leave it whole
    numbered = parse_readings(pronunciation)
    learned_keys = {_reading_key(r) for r in learned}
    keep = [i for i, r in enumerate(numbered) if _reading_key(r) in learned_keys or r.endswith("5")]
    if not keep:
        common = _reading_key(most_common_reading(character))
        keys = [_reading_key(r) for r in numbered]
        keep = [keys.index(common)] if common in keys else [0]
    return " / ".join(pron_groups[i] for i in keep), " / ".join(front_groups[i] for i in keep)


def _gloss_for_reading(definitions: list[dict], reading: str, learned_words: list[tuple[str, str]]) -> str:
    senses = [
        s.strip()
        for d in definitions
        if d["pinyin"].replace("u:", "v").replace("U:", "V").lower() == reading
        for s in d["definition"].split("/")
    ]
    gloss = next((s for s in senses if not s.lower().startswith("surname") and not _is_rare_sense(s)), None)
    if gloss:
        return gloss
    if learned_words:
        # front is the English side of the card: never put the word itself in it
        meaning = learned_words[0][1]
        if meaning:
            return f"used in the word for {meaning}"
    return senses[0] if senses else "no definition available"


def sync_learned_readings(learned: dict[str, dict[str, list[tuple[str, str]]]]) -> int:
    """Nightly: add to existing cards every reading a studied word uses that
    the card doesn't list yet (and that wasn't removed by hand). Clears
    pronunciation_checked_at so the authoring review checks the new gloss
    and reading order. daily_words_generated_at is cleared too, so
    refresh_hanzi regroups the card's example words in this same run and it
    never shows words under the wrong reading."""
    cards = sb_select_all("hanzi_cards", "select=note_id,character,pronunciation,front,removed_readings")
    changed = 0
    for card in cards:
        char = card["character"]
        if char not in learned:
            continue
        pronunciation = card.get("pronunciation") or ""
        current = {_reading_key(r) for r in parse_readings(pronunciation)}
        removed = {_reading_key(r) for r in card.get("removed_readings") or []}
        toned_bases = {r[:-1] for r in current if not r.endswith("5")}
        missing = [
            r for r in learned[char]
            if _reading_key(r) not in current and _reading_key(r) not in removed
            # an unstressed listing (个 "ge") of a syllable the card already
            # has with a tone (gè) is the same reading, not a new one
            and not (r.endswith("5") and _reading_key(r)[:-1] in toned_bases)
        ]
        if not missing:
            continue
        lookup = subprocess.run(
            [NODE_BIN, "tools/hanzi_lookup.js", char],
            cwd=ANKI_HANZI_ROOT, capture_output=True, text=True, check=True,
        )
        definitions = json.loads(lookup.stdout).get(char, {}).get("definitions", [])
        pron_parts = [g for g in pronunciation.split(" / ") if g.strip()]
        front_parts = [g for g in (card.get("front") or "").split(" / ") if g.strip()]
        for r in missing:
            pron_parts.append(f"{to_tone(r)}, {r}")
            front_parts.append(f"{r.rstrip('0123456789')} ({_gloss_for_reading(definitions, r, learned[char][r])})")
        sb_update_by("hanzi_cards", "note_id", card["note_id"], {
            "pronunciation": " / ".join(pron_parts),
            "front": " / ".join(front_parts),
            "pronunciation_checked_at": None,
            "daily_words_generated_at": None,
        })
        words = ", ".join(f"{r} ({learned[char][r][0][0]})" for r in missing)
        print(f"  {char}: added {words}")
        changed += 1
    return changed


def pick_example_words(character: str, count: int = 3, pronunciation: str = "", known: dict | None = None) -> list[list[tuple[str, str]]]:
    """No generative AI here — real, frequency-tiered example words (with
    their dictionary definitions) from the same `hanzi` npm data
    tools/hanzi_lookup.js already uses during card authoring, just randomly
    sampled fresh each refresh. Returns a list of (word, meaning) groups, one
    group per reading in `pronunciation`'s order (a single group if there's
    only one reading, or `pronunciation` wasn't given) — mirroring the same
    per-pronunciation grouping already required of the static `examples`
    field, so a multi-reading character's daily words don't silently mix
    e.g. 都市 (du1) in with 全都 (dou1) with nothing to tell them apart.

    CC-CEDICT capitalizes the first pinyin syllable of proper nouns (names,
    places, brands) — e.g. "Jia1 le4 bi3 Hai3" for 加勒比海 — and this data
    is frequency-within-this-character, not frequency overall, so even the
    "high" tier is often mostly proper nouns for a rarer character. Filter
    those out, then exhaust the higher tiers before falling back to lower
    ones, rather than sampling uniformly across all three.

    Words Adam has studied (`known`, from build_learned_reading_index:
    {reading: [(word, meaning)]}) come first, in a fresh random order each
    refresh; dictionary words only fill whatever slots are left."""
    if known is None:
        known = learned_index().get(character, {})
    known_pool: dict[str, list[tuple[str, str]]] = {}
    for r, ws in known.items():
        pool = [(w, m) for w, m in ws if w != character and m]
        random.shuffle(pool)
        known_pool[_reading_key(r)] = pool

    def take_known(reading: str | None, seen: set[str]) -> list[tuple[str, str]]:
        pools = [known_pool.get(_reading_key(reading), [])] if reading else list(known_pool.values())
        for pool in pools:
            while pool:
                pair = pool.pop()
                if pair[0] not in seen:
                    return [pair]
        return []

    result = subprocess.run(
        [NODE_BIN, "tools/hanzi_lookup.js", character],
        cwd=ANKI_HANZI_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    data = json.loads(result.stdout)[character]

    # daily_words displays each pair as "word (meaning)" — a definition that
    # already has its own parenthetical (e.g. 陪都's "provisional capital of
    # a country (e.g. in time of war)") would nest as "word (meaning (e.g.
    # ...))" otherwise.
    def strip_parens(meaning: str) -> str:
        return re.sub(r"\s*\([^)]*\)", "", meaning).strip()

    # Proper-noun definitions are often long descriptive glosses rather than
    # a plain word/phrase meaning — e.g. 成都's is "Chengdu subprovincial
    # city and capital of Sichuan province 四川 in southwest China". Cut at
    # the first comma/colon/semicolon (the common "Name, description" or
    # "name: description" pattern), else fall back to just the leading
    # capitalized-word run (the actual name). Unlike a comma, that cut point
    # can itself still be long (e.g. 唐僧's "Xuanzang, Tang dynasty Buddhist
    # monk and translator, who traveled..." is 7 words before the second
    # comma) — so the word-count cap below always applies, even after
    # cutting, not just on the uncut fallback path. Self-limiting: an
    # ordinary short lowercase-starting meaning passes through unchanged.
    # If nothing short survives, return None — the caller drops this word as
    # a candidate rather than show a run-on definition; a different (often
    # more common) example word will be picked instead.
    def is_self_transliteration(name: str, pinyin: str) -> bool:
        """Whether `name` (a leading capitalized-word run pulled out of a
        definition) is actually the romanization of the word this definition
        belongs to — e.g. 万全's "Wanquan" (pinyin "wan2 quan2") — rather than
        an unrelated capitalized word that just happened to start the
        sentence — e.g. 证监会's "China" (pinyin "zheng4 jian4 hui4"), pulled
        from the descriptive definition "China securities regulatory
        commission CSRC". Compares both with spaces/apostrophes/tone digits
        stripped, since transliterations often merge or split syllables
        differently than the space-separated pinyin does (加勒比海 ->
        "Jia1 le4 bi3 Hai3" -> "Jialebi Hai" or similar)."""
        norm = lambda s: re.sub(r"[^a-z]", "", s.lower())
        name_n, pinyin_n = norm(name), norm(re.sub(r"\d", "", pinyin))
        # A prefix relation, not exact equality — the extracted name is
        # usually a truncated lead-in to a longer construct (万全 -> "Wanquan"
        # out of "Wanquan county in Zhangjiakou..."), and occasionally the
        # reverse (accented pinyin like "Hànzhōng" strips to fewer ASCII
        # letters than its own tone-stripped numbered form).
        return pinyin_n.startswith(name_n) or name_n.startswith(pinyin_n)

    def clean_meaning(meaning: str, pinyin: str = "") -> str | None:
        meaning = strip_parens(meaning)
        for sep in (",", ":", ";"):
            if sep in meaning:
                meaning = meaning.split(sep)[0].strip()
                break
        words = meaning.split()
        if len(words) <= 4:
            # A short gloss can still be a raw CC-CEDICT cross-reference like
            # 中纪委's "abbr. for 中共中央紀律檢查委員會|中共中央纪律检查委员会" —
            # Chinese characters in the English gloss are never acceptable.
            return None if _CJK_RE.search(meaning) else meaning
        name_words: list[str] = []
        for w in words:
            if w[:1].isupper():
                name_words.append(w)
            else:
                break
        if not name_words:
            return None
        name = " ".join(name_words)
        # A single leading capitalized word is usually the word's own
        # transliterated name (万全 -> "Wanquan") — genuinely meaningful on
        # its own — but occasionally it's just a truncated fragment of a
        # longer institutional definition (证监会's "China securities
        # regulatory commission CSRC" -> "China", which isn't 证监会's name
        # at all). Distinguish by checking whether the extracted word is
        # actually this word's own romanization; a 2+-word run (e.g. "Sun
        # Yat-sen") is essentially always a real name already, so only the
        # single-word case needs this check.
        if len(name_words) == 1 and not is_self_transliteration(name, pinyin):
            return None
        return name

    # A CC-CEDICT entry's first "/"-separated sense is sometimes the long
    # descriptive one while a later sense is short and plain (e.g. 眼神's
    # first sense is "expression or emotion showing in one's eyes" but its
    # second is just "meaningful glance"; 下酒's second sense "to down one's
    # drink" beats its first). Try senses in order and use the first one
    # clean_meaning can shorten, instead of giving up after the first.
    def first_clean_sense(definition: str, pinyin: str = "") -> str | None:
        for sense in definition.split("/"):
            cleaned = clean_meaning(sense.strip(), pinyin)
            if cleaned is not None:
                return cleaned
        return None

    def tier_words(tier: str, allow_proper: bool = False) -> list[tuple[str, str, str]]:
        # Low tier for a common character is overwhelmingly place/name
        # entries (52 of 52 for 都, mostly obscure counties) — mixing those
        # in as a "why not, there's room" filler produces a different random
        # obscure place name each refresh. Proper nouns only compete for a
        # slot when they come from high/medium tier; low tier stays
        # non-proper-noun only regardless of allow_proper.
        proper_ok = allow_proper and tier != "low"
        result = []
        for item in data.get("examples", {}).get(tier, []):
            if item["simplified"] == character:
                continue
            if not (proper_ok or not item["pinyin"][:1].isupper()):
                continue
            if _is_rare_definition(item["definition"]):
                continue
            meaning = first_clean_sense(item["definition"], item["pinyin"])
            if meaning is None:
                continue
            pinyin = _WORD_PINYIN_FIXES.get(item["simplified"], item["pinyin"])
            result.append((item["simplified"], meaning, pinyin))
        return result

    def char_reading(word: str, word_pinyin: str) -> str | None:
        idx = word.find(character)
        syllables = word_pinyin.split()
        if not (0 <= idx < len(syllables)):
            return None
        # CC-CEDICT (this tool's source) writes ü as "u:" (e.g. 绿's "lu:4"),
        # but `pronunciation` normalizes it to "v" ("lv4", matching
        # build_pronunciation_and_front's own convention) — without this,
        # every word containing a ü-reading character silently matched
        # nothing and lost all its example-word candidates.
        return syllables[idx].lower().replace("u:", "v")

    def collect_flat(reading: str | None) -> list[tuple[str, str]]:
        # When the card has a single known reading, a candidate word must
        # actually use THAT reading for this character — e.g. once 监's rare
        # jiàn reading is pruned from `pronunciation`, 太监 (which realizes
        # 监 as jiàn, not the card's jiān) must not slip in as an example
        # just because it contains the character. Without this, dropping a
        # reading from `pronunciation` doesn't stop its vocabulary from
        # silently leaking into daily_words. No filter when `reading` is
        # None (pronunciation wasn't available to parse at all).
        def matches(w: str, p: str) -> bool:
            return reading is None or char_reading(w, p) == reading

        selected: list[tuple[str, str]] = []
        seen: set[str] = set()
        while len(selected) < count:
            pick = take_known(reading, seen)
            if not pick:
                break
            selected.extend(pick)
            seen.add(pick[0][0])

        # Guarantee one non-proper-noun word first, if any exist at all —
        # otherwise a character whose entire vocabulary is proper nouns
        # (e.g. 俄, almost exclusively "Russia"/country names) would have
        # nothing to show, and one unlucky enough to have both common and
        # proper candidates could still end up all-proper by chance.
        for tier in ("high", "medium", "low"):
            if selected:
                break  # a known word already fills the "one plain word" slot
            candidates = [(w, m) for w, m, p in tier_words(tier, allow_proper=False) if w not in seen and matches(w, p)]
            if candidates:
                pick = random.choice(candidates)
                selected.append(pick)
                seen.add(pick[0])
                break

        # Fill remaining slots from the full tier-cascaded pool — proper
        # nouns compete normally here, same as any other candidate.
        for tier in ("high", "medium", "low"):
            if len(selected) >= count:
                break
            candidates = [(w, m) for w, m, p in tier_words(tier, allow_proper=True) if w not in seen and matches(w, p)]
            random.shuffle(candidates)
            for pair in candidates:
                if len(selected) >= count:
                    break
                selected.append(pair)
                seen.add(pair[0])
        return selected

    readings = parse_readings(pronunciation) if pronunciation else []
    if len(readings) <= 1:
        return [collect_flat(readings[0] if readings else None)]

    def pick_for_reading(reading: str, needed: int, seen: set[str], allow_proper: bool) -> list[tuple[str, str]]:
        picked: list[tuple[str, str]] = []
        for tier in ("high", "medium", "low"):
            if len(picked) >= needed:
                break
            candidates = [
                (w, m) for w, m, p in tier_words(tier, allow_proper)
                if w not in seen and char_reading(w, p) == reading
            ]
            random.shuffle(candidates)
            for pair in candidates:
                if len(picked) >= needed:
                    break
                picked.append(pair)
        return picked

    def collect_grouped() -> dict[str, list[tuple[str, str]]]:
        seen_words: set[str] = set()
        groups: dict[str, list[tuple[str, str]]] = {r: [] for r in readings}

        # Guarantee at least one non-proper-noun word per reading first
        # (matching the "examples must cover all pronunciations" rule) —
        # falling back to a proper noun only if that reading has nothing
        # else at all. Remaining slots then draw from the full mixed pool,
        # rotating through readings with unused candidates.
        for r in readings:
            picks = take_known(r, seen_words) or pick_for_reading(r, 1, seen_words, allow_proper=False) or pick_for_reading(
                r, 1, seen_words, allow_proper=True
            )
            groups[r].extend(picks)
            seen_words.update(w for w, _ in picks)

        active = list(readings)
        while active and sum(len(v) for v in groups.values()) < count:
            r = active.pop(0)
            picks = take_known(r, seen_words) or pick_for_reading(r, 1, seen_words, allow_proper=True)
            if picks:
                groups[r].extend(picks)
                seen_words.update(w for w, _ in picks)
                active.append(r)
        return groups

    groups = collect_grouped()
    # An empty group is kept (rendered as a placeholder by the callers), not
    # dropped — dropping it also dropped its " / " separator, so daily_words
    # stopped lining up with the card's readings (圈: three readings, two
    # word groups, each shown next to the wrong reading). Usually means the
    # reading is rare enough to prune from `pronunciation`; flag it.
    for r in readings:
        if not groups[r]:
            print(f"  WARNING {character}: no example words for reading {r} — consider dropping it from pronunciation")
    return [groups[r] for r in readings]


def format_daily_words(groups: list[list[tuple[str, str]]]) -> str:
    """"/" between pronunciation groups, "; " between words within one —
    mirroring the static `examples` field's convention. An empty group keeps
    its slot as a placeholder so groups stay 1:1 with the readings."""
    return " / ".join(
        "; ".join(f"{word} ({meaning})" for word, meaning in group) or _NO_WORDS_PLACEHOLDER
        for group in groups
    )


def refresh_hanzi(limit=None, settings=None):
    settings = settings if settings is not None else load_settings()
    word_count = get_setting(settings, "hanzi", "word_count")
    voice = get_setting(settings, "hanzi", "voice")
    cards = sb_select_all(
        "hanzi_cards",
        "select=note_id,character,pronunciation,mod,interval,reps,type,daily_words_generated_at,pronunciation_checked_at",
    )
    due_today_count = sum(1 for c in cards if is_due_today(c))
    # daily_words is grouped one-group-per-reading (pick_example_words), so
    # a reading getting dropped/added by the nightly "Hanzi pronunciation
    # commonality check" routine can leave it out of sync with the current
    # pronunciation field — e.g. 熟 down to one reading but daily_words
    # still showing two groups from when it had two. That's a content
    # mismatch, not a review-schedule event, so it's refreshed independent
    # of is_due_today/needs_refresh whenever pronunciation_checked_at is
    # newer than the last daily_words generation.
    def pronunciation_rechecked_since_words(c):
        checked = c.get("pronunciation_checked_at")
        generated = c.get("daily_words_generated_at")
        if not checked:
            return False
        if not generated:
            return True
        return datetime.fromisoformat(checked.replace("Z", "+00:00")) > datetime.fromisoformat(generated.replace("Z", "+00:00"))

    due = [
        c for c in cards
        if (is_due_today(c) and needs_refresh(c, "daily_words_generated_at"))
        or pronunciation_rechecked_since_words(c)
        # cleared by sync_learned_readings after adding a reading
        or not c.get("daily_words_generated_at")
    ]
    if limit is not None:
        due = due[:limit]
    print(f"hanzi_cards: {due_today_count} due today, {len(due)} need fresh words.")
    ok = failed = 0
    for card in due:
        char = card["character"]
        note_id = card["note_id"]
        pronunciation = card.get("pronunciation") or ""
        result = {}

        def do_it(char=char, note_id=note_id, pronunciation=pronunciation, result=result):
            groups = pick_example_words(char, word_count, pronunciation)
            if not any(groups) and len(parse_readings(pronunciation)) == 1:
                # The one reading has no words filed under it (谁: the
                # dictionary files its words under shuí, not shéi) — any
                # word with the character is better than none.
                groups = pick_example_words(char, word_count, "")
            all_words = [w for group in groups for w, _ in group]
            spoken = spoken_example_words(char, pronunciation, groups)
            # Nothing at all (啊, 耶: interjections with no compounds): store
            # the placeholder so the card isn't retried and failed nightly.
            daily_words = format_daily_words(groups) if all_words else _NO_WORDS_PLACEHOLDER
            sb_update_by("hanzi_cards", "note_id", note_id, {
                "daily_words": daily_words,
                "daily_words_audio_url": (
                    generate_word_list_audio(spoken, "hanzi-words", str(note_id), voice) if all_words else None
                ),
                "daily_words_generated_at": datetime.now(timezone.utc).isoformat(),
            })
            result["daily_words"] = daily_words

        if with_retries(do_it, char, "hanzi_cards", str(note_id)):
            print(f"  {char}: {result['daily_words']}")
            ok += 1
        else:
            failed += 1
    return ok, failed, due_today_count


# --- Auto-replenish new cards (hanzi & hsk3) -----------------------------
#
# The "new cards per day" setting only caps how many *existing* never-
# reviewed cards get shown each day — it never creates more when the pool
# runs low. These two functions top the pool back up to that same target
# during the nightly run: hanzi picks up the next character in frequency-
# rank order, hsk3 introduces the next word in lowest-to-highest level
# order.
#
# Hanzi card authoring here is deliberately mechanical — no LLM judgment
# calls (the meaning-pruning/component-selection rules a human author used
# to apply by hand, formerly docs/rules.md, retired 2026-09-09) — because
# this Python code has no access to real research, only whatever CC-CEDICT/
# the local `hanzi` npm package hands back. That's fine: a freshly created
# row is a first draft, not the final card. The "Hanzi card authoring
# review" nightly cloud routine (Supabase MCP + web search, not an API call
# from here) is the actual authoring step — it reviews every card (new or
# backlog) not yet marked `pronunciation_checked_at` and fixes exactly the
# things this mechanical construction can't: genuine reading commonality,
# the surname-reading-listed-first bug, cross-reference glosses that need
# resolving to a real meaning, and component phrasing/meaning quality.

def lookup_at_rank(rank: int) -> dict:
    result = subprocess.run(
        [NODE_BIN, "tools/hanzi_lookup.js", "--at", str(rank)],
        cwd=ANKI_HANZI_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout)


def build_pronunciation_and_front(definitions: list[dict]) -> tuple[str, str]:
    """Mechanical construction — every non-proper-noun reading the corpus
    has for this character is kept here, with no rarity judgment at all. An
    automated substring/regex rarity check (an earlier version of this
    function had one) can't tell a reading that's genuinely rare from one
    that's just a CC-CEDICT cross-reference to a common compound word — e.g.
    同's tong4 is literally defined as "see 衚衕|胡同[hu2 tong4]", which reads
    exactly like 熟's "see 熟[shu2]" cross-reference to a pattern-matcher,
    but 胡同 (hútòng, "alleyway") is an everyday word while 熟's other
    reading is genuine noise — no regex can tell those apart. That judgment
    (worth studying or not, and writing a clean gloss when CC-CEDICT's own
    text is just a cross-reference pointer) is made deliberately by the
    "Hanzi card authoring review" cloud routine instead — it researches each
    reading (web search, not just recall) rather than pattern-matching
    CC-CEDICT's tags, and runs nightly against every not-yet-reviewed card
    via the Supabase MCP connector, not an API call from here.

    A reading whose pinyin starts uppercase is a surname/proper-noun sense
    (same convention as pick_example_words) and is excluded by default —
    but a character in the frequency corpus that happens to have ONLY a
    surname reading (e.g. 宋 — rank 988, whose only CC-CEDICT entry is
    "Song4") still gets a card rather than being skipped entirely, falling
    back to including it. Never silently drop a character the corpus
    considered common enough to include at all."""
    def extract(only_non_proper: bool) -> tuple[list[str], list[str]]:
        # CC-CEDICT can carry several separate entries for the exact same
        # reading (e.g. 系's xi4 has four, one of them tagged "(literary)")
        # — picking one entry at a time in raw order used to permanently
        # mark that reading "seen" the moment the FIRST entry was tried,
        # silently discarding every entry that followed for the same
        # reading even when a later one had a cleaner gloss to offer. Group
        # by reading first, so every entry sharing a reading gets a chance
        # to contribute its best gloss. CC-CEDICT also writes ü as "u:"
        # (e.g. 女's nu:3) — normalize to pypinyin's "v" convention before
        # it's used anywhere, or to_tone renders it as a broken "nǔ:"
        # instead of "nǚ".
        groups: dict[str, list[dict]] = {}
        order: list[str] = []
        display_py: dict[str, str] = {}
        for d in definitions:
            py = d["pinyin"].replace("u:", "v").replace("U:", "V")
            if only_non_proper and py[:1].isupper():
                continue
            py_key = py.lower()
            if py_key not in groups:
                groups[py_key] = []
                order.append(py_key)
                display_py[py_key] = py
            groups[py_key].append(d)

        pron_parts, front_parts = [], []
        for py_key in order:
            # Prefer a non-surname, non-rare-tagged sense as the displayed
            # gloss (readability only — this never excludes the reading
            # itself, just picks a better sense to show when one exists),
            # falling back to just non-surname, then to the first sense
            # outright (e.g. 宋, whose only sense is "surname Song").
            all_senses = [s.strip() for d in groups[py_key] for s in d["definition"].split("/")]
            gloss = next((s for s in all_senses if not s.lower().startswith("surname") and not _is_rare_sense(s)), None)
            if gloss is None:
                gloss = next((s for s in all_senses if not s.lower().startswith("surname")), all_senses[0])
            py = display_py[py_key]
            pron_parts.append(f"{to_tone(py)}, {py}")
            front_parts.append(f"{py.rstrip('0123456789')} ({gloss})")
        return pron_parts, front_parts

    pron_parts, front_parts = extract(only_non_proper=True)
    if not pron_parts:
        pron_parts, front_parts = extract(only_non_proper=False)
    return " / ".join(pron_parts), " / ".join(front_parts)


_UNUSABLE_COMPONENT_MEANINGS = {"n/a", "no glyph available"}


def build_components(components: dict, char: str, front: str) -> str:
    """Never skip a character for lacking usable components — a basic/
    atomic character (matching the existing convention seen in cards like
    一/002_一.json) is its own component when the tool's once/radical
    decomposition is entirely N/A."""
    def usable(entries):
        return [(e["component"], e["meaning"]) for e in entries if e["meaning"].strip().lower() not in _UNUSABLE_COMPONENT_MEANINGS]

    once = components.get("once", [])
    radical = components.get("radical", [])
    once_ok, radical_ok = usable(once), usable(radical)
    # Filtering N/A entries out of the once-level split can leave a partial
    # breakdown — 培 is 土 + 咅, and 咅 has no meaning, so it came out as just
    # "土 (earth)" with the whole right side missing. Only take the once
    # level when every part survived; otherwise prefer the finer radical
    # level (培 -> 土, 立, 口) if that one's complete, and failing both, the
    # level that lost the least.
    if once and len(once_ok) == len(once):
        picked = once_ok
    elif radical and len(radical_ok) == len(radical):
        picked = radical_ok
    else:
        picked = max(once_ok, radical_ok, key=len)
    if not picked:
        # front may join multiple readings with " / " — take just the first
        # reading's gloss (first "(" to the next ")"), not everything up to
        # the last closing paren across all readings.
        own_gloss = front.split("(", 1)[1].split(")", 1)[0] if "(" in front else front
        picked = [(char, own_gloss)]
    return ", ".join(f"{c} ({m})" for c, m in picked)


# Unstudied hanzi cards kept ready beyond the daily "new cards" setting.
HANZI_NEW_BUFFER = 5


def replenish_hanzi_new_cards(limit=None, settings=None):
    settings = settings if settings is not None else load_settings()
    target = get_new_cards_target(settings, "hanzi")
    word_count = get_setting(settings, "hanzi", "word_count")
    voice = get_setting(settings, "hanzi", "voice")

    # The site only shows `target` new hanzi cards per day (like the other
    # decks), so the pool here is just stock: top it up to tomorrow's
    # `target` plus a small buffer, so the deck never runs dry and a raised
    # setting takes effect right away. Re-running the same day is a no-op.
    current_new = len(sb_select_all("hanzi_cards", "select=note_id&or=(reps.eq.0,reps.is.null)"))
    shortfall = max(0, target + HANZI_NEW_BUFFER - current_new)
    if limit is not None:
        shortfall = min(shortfall, limit)
    print(f"hanzi_cards: {current_new} new cards, target {target}, shortfall {shortfall}.")
    if shortfall == 0:
        return 0, 0, shortfall

    db_ranks = [r["rank"] for r in sb_select_all("hanzi_cards", "select=rank")]
    rank = max([*db_ranks, 0]) + 1
    existing_chars = {r["character"] for r in sb_select_all("hanzi_cards", "select=character")}

    created = failed = 0
    scanned = 0
    attempts_budget = shortfall + 50  # safety valve against a systemic failure looping forever
    while created < shortfall and scanned < attempts_budget:
        result = {}

        def do_it(rank=rank, result=result):
            data = lookup_at_rank(rank)
            char = data.get("character")
            if not char or not _CJK_RE.fullmatch(char) or char in existing_chars:
                result["skip"] = True
                return
            # Never fail out on a character the corpus considered common
            # enough to include at all (e.g. rank 988, 宋 — every one of its
            # readings was a surname sense) — build_pronunciation_and_front
            # already falls back to the surname reading itself. As a final
            # backstop for the (unobserved so far) case of a fully-empty
            # definitions list, fall back further to the corpus's own raw
            # pinyin list, which is always present for any character it
            # returns at all.
            pronunciation, front = build_pronunciation_and_front(data["definitions"])
            if not pronunciation:
                pron_parts = [f"{to_tone(py)}, {py}" for py in data.get("pinyin", [])]
                pronunciation = " / ".join(pron_parts)
                front = " / ".join(f"{py.rstrip('0123456789')} (no definition available)" for py in data.get("pinyin", []))
            # Only readings Adam has met in a studied word (see
            # build_learned_reading_index), else the most common one.
            pronunciation, front = filter_to_learned_readings(char, pronunciation, front, learned_index().get(char, {}))
            components = build_components(data["components"], char, front)

            note_id = next_negative_note_id()
            row = {
                "note_id": note_id, "character": char, "rank": rank,
                "pronunciation": pronunciation, "front": front, "components": components,
                "examples": "",  # never rendered for hanzi cards — daily_words is, instead
                "picture_url": None, "card_id": note_id,
                "interval": 0, "reps": 0, "lapses": 0, "factor": DEFAULT_FACTOR,
                "queue": 0, "due": 0, "type": 0, "mod": int(time.time()), "learning_step": None,
            }
            groups = pick_example_words(char, word_count, pronunciation)
            if any(groups):
                all_words = [w for g in groups for w, _ in g]
                row["daily_words"] = format_daily_words(groups)
                row["daily_words_audio_url"] = generate_word_list_audio(
                    spoken_example_words(char, pronunciation, groups), "hanzi-words", str(note_id), voice)
                row["daily_words_generated_at"] = datetime.now(timezone.utc).isoformat()

            sb_request("POST", "/rest/v1/hanzi_cards", body=row)
            existing_chars.add(char)
            result.update(char=char, note_id=note_id)

        if with_retries(do_it, f"rank {rank}", "hanzi_cards", str(rank)):
            if result.get("skip"):
                print(f"  rank {rank}: skipped (non-CJK entry or duplicate character)")
            else:
                print(f"  rank {rank}: created {result['char']!r} (note_id {result['note_id']})")
                created += 1
        else:
            failed += 1
        rank += 1
        scanned += 1
    return created, failed, shortfall


HSK_LEVEL_ORDER = ["hsk1", "hsk2", "hsk3", "hsk4", "hsk5", "hsk6", "hsk7-9"]


def replenish_hsk3_new_cards(limit=None, settings=None):
    settings = settings if settings is not None else load_settings()
    target = get_new_cards_target(settings, "hsk3")
    max_chars = get_setting(settings, "hsk3", "sentence_max_chars")
    voice = get_setting(settings, "hsk3", "voice")

    current_new = len(sb_select_all("hsk3_words", "select=word&known=eq.true&or=(reps.eq.0,reps.is.null)"))
    shortfall = max(0, target - current_new)
    if limit is not None:
        shortfall = min(shortfall, limit)
    print(f"hsk3_words: {current_new} new cards, target {target}, shortfall {shortfall}.")
    if shortfall == 0:
        return 0, 0, shortfall

    created = failed = 0
    for level in HSK_LEVEL_ORDER:
        if created >= shortfall:
            break
        remaining = shortfall - created
        # Over-fetch for retry headroom without extra round trips per failure.
        # No ordinal column reflects true intra-level frequency order for an
        # unrevealed row (note_id is null until known) — word ASC just gives
        # a stable, deterministic "next," not a curriculum-accurate one.
        candidates = sb_select(
            "hsk3_words",
            f"select=word,meaning&level=eq.{level}&known=eq.false&order=word.asc&limit={remaining * 3}",
        )
        for row in candidates:
            if created >= shortfall:
                break
            word, meaning = row["word"], row.get("meaning")

            def do_it(word=word, meaning=meaning, level=level):
                sentence = generate_sentence(word, meaning or "", max_chars, level=level)
                sb_update_by("hsk3_words", "word", word, {
                    "known": True,
                    "interval": 0, "reps": 0, "lapses": 0, "factor": DEFAULT_FACTOR,
                    "queue": 0, "due": 0, "type": 0, "mod": int(time.time()),
                    "sentence": sentence,
                    "sentence_meaning": generate_translation(sentence, word, meaning),
                    "sentence_pinyin": generate_pinyin(sentence),
                    "sentence_audio_url": generate_audio_url(word, sentence, "hsk3-sentence-audio", word, voice),
                    "sentence_generated_at": datetime.now(timezone.utc).isoformat(),
                })

            if with_retries(do_it, word, "hsk3_words", word):
                print(f"  {word} ({level}): now known, initial sentence generated")
                created += 1
            else:
                failed += 1
    return created, failed, shortfall


# --- Screenshot-to-flashcard pipeline (random_words / idioms) -----------
#
# Uploaded from a phone via the upload icon on Bøtkjær.com's random_words or
# idioms deck-overview screen (a dictionary-app lookup popup: word + pinyin +
# definition) into the screenshot_queue table + mandarin-media/screenshots/
# storage prefix, tagged with which of the two decks it's destined for
# (target_source). Each pending row gets
# OCR'd locally (macOS Vision framework — no network call, no API key,
# consistent with the rest of this pipeline being fully local), the target
# word extracted by the local LLM, its meaning looked up (CC-CEDICT first,
# LLM fallback for slang CC-CEDICT doesn't have — verified during design:
# 成语/骆驼/昵称/赞美 all have entries, 内卷/摆烂 don't), and a new
# words_phrases row created — with its initial sentence/translation/audio
# generated immediately, since a reps=0 card is invisible to
# refresh_words_phrases()'s due-cycle scan (is_due_today() returns False
# for reps==0) until it's actually reviewed once.

_next_negative_wp_note_id = None


def next_negative_wp_note_id() -> int:
    """Same convention as supabase_helpers.py's own next_negative_note_id(),
    but scoped to words_phrases specifically — that one is scoped to
    hanzi_cards and shared with a separate "Anki random words" sibling
    project, so it can't just be reused via that import."""
    global _next_negative_wp_note_id
    if _next_negative_wp_note_id is None:
        existing = sb_select("words_phrases", "select=note_id&note_id=lt.0&order=note_id.asc&limit=1")
        _next_negative_wp_note_id = (existing[0]["note_id"] - 1) if existing else -1
    note_id = _next_negative_wp_note_id
    _next_negative_wp_note_id -= 1
    return note_id


def ocr_image(image_path: str) -> str:
    """Local OCR via macOS Vision framework — no network call, no API key.
    Returns raw recognized text, one block per line, in Vision's default
    top-to-bottom ordering. Callers must not assume any particular field
    order (a dictionary popup's OCR dump mixes the word/pinyin/definition
    with UI chrome in whatever order Vision detects text blocks) — the LLM
    extraction step handles that."""
    import Quartz
    import Vision
    from Foundation import NSURL

    url = NSURL.fileURLWithPath_(image_path)
    source = Quartz.CGImageSourceCreateWithURL(url, None)
    cg_image = Quartz.CGImageSourceCreateImageAtIndex(source, 0, None)

    request = Vision.VNRecognizeTextRequest.alloc().init()
    request.setRecognitionLanguages_(["zh-Hans", "zh-Hant", "en-US"])
    # A dictionary popup is an isolated word, not prose — language
    # correction is more likely to "fix" a rare-but-correct character into
    # a common one than to help. Revisit after seeing real screenshots.
    request.setUsesLanguageCorrection_(False)

    handler = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(cg_image, {})
    success, error = handler.performRequests_error_([request], None)
    if not success:
        raise RuntimeError(f"Vision OCR failed: {error}")

    lines = []
    for result in request.results():
        candidate = result.topCandidates_(1)[0]
        lines.append(candidate.string())
    return "\n".join(lines)


# A Pleco-style dictionary card's headword line OCRs as the CJK word
# immediately followed by its own pinyin with no space (e.g. "交易jiaoyi")
# — measured directly: the small local LLM asked to pick the queried word
# out of a noisy OCR dump reliably grabs the surrounding example sentence
# instead (感觉短线交易 for a screenshot that only ever queried 交易), even
# with an explicit instruction and worked structural description of where
# the real headword sits. This is a plain regex + a pinyin cross-check
# instead of asking the LLM to do spatial reasoning it can't reliably do.
_WORD_PINYIN_LINE_RE = re.compile(r"^([一-鿿]{1,6})([a-zA-Zàáǎāèéěēìíǐīòóǒōùúǔūüǖǘǚǜ]+)$")


def _extract_word_from_pinyin_line(raw_text: str) -> str | None:
    for line in raw_text.splitlines():
        m = _WORD_PINYIN_LINE_RE.fullmatch(line.strip())
        if not m:
            continue
        candidate, ocr_pinyin = m.group(1), m.group(2)
        expected = "".join(s[0] for s in pinyin(candidate, style=Style.NORMAL)).lower()
        if expected == ocr_pinyin.lower():
            return candidate
    return None


def extract_word_and_meaning_from_ocr(raw_text: str) -> tuple[str | None, str | None]:
    """Raw OCR text from a dictionary-popup screenshot includes UI chrome
    (button labels, app name, status bar text) alongside the actual
    word/pinyin/definition. First tries the deterministic headword+pinyin
    line match above; only asks the LLM to pick out the target Chinese word
    (the one being looked up, not any word incidentally appearing inside
    the definition) when that fails (e.g. a dictionary app whose popup
    doesn't put word and pinyin on one unspaced line). Also asks the LLM
    for the definition shown, if present — a real dictionary popup usually
    shows one, and it's more authoritative than re-deriving one afterward
    (CC-CEDICT's generic first sense, or the LLM's own guess), since it's
    literally what the app said for that specific word/sense. Returns
    (None, None) for a word it can't identify, or (word, None) when no
    usable definition is visible in the OCR text — callers fall through to
    lookup_word_meaning()/generate_meaning() then."""
    # A non-dictionary-popup screenshot (a random photo, a blank/noise
    # image) often OCRs to nothing at all — measured: the LLM hallucinated
    # a plausible-looking word ("查询", "query/search") rather than
    # admitting it found nothing, when asked to extract a word from empty
    # input. Short-circuit before the LLM ever sees an empty prompt.
    if not raw_text.strip():
        return None, None

    deterministic_word = _extract_word_from_pinyin_line(raw_text)
    prompt = (
        f"下面是一张词典查询截图经过OCR识别出的文字，混有界面按钮文字、应用名称、"
        f"以及一整句被查询词语所在的原文/例句等无关内容。这类截图通常同时包含："
        f"(a) 一整句原文或例句，其中被查询的词会被高亮标出，字体可能很大；"
        f"(b) 词典释义卡片，卡片开头是被查询的确切词语（通常只有1到4个字），"
        f"紧跟着这个词的拼音注音，然后是词性（VERB/NOUN等）和英文释义。\n\n"
        f"请完成两件事：\n"
        f"1. 找出词典释义卡片里作为词条标题的那个确切词语——就是紧跟在拼音注音"
        f"前面的那几个字。不要输出它所在的那一整句原文或例句，也不要输出比"
        f"这个词条标题更长的短语，即使那句话里的字体更大更醒目。\n"
        f"2. 把词典释义卡片里这个词的释义整理成简短的英文释义；"
        f"如果截图里根本没有释义卡片，就写\"无\"。\n\n"
        f"严格按照这个格式输出，不要输出其他任何文字：\n"
        f"词语：<词语>\n"
        f"释义：<英文释义或\"无\">\n\n"
        f"OCR识别文字：\n{raw_text}"
    )
    out = llm().create_chat_completion(
        messages=[{"role": "user", "content": prompt}],
        max_tokens=80,
        temperature=0.0,
    )
    text = out["choices"][0]["message"]["content"].strip()

    word_match = re.search(r"词语[：:]\s*(\S+)", text)
    word = word_match.group(1).strip() if word_match else None
    if word and not _CJK_RE.fullmatch(word):
        word = None
    # The deterministic headword+pinyin match is more trustworthy than the
    # LLM's own answer whenever it fired — override rather than only using
    # it as a fallback, since the LLM picks the wrong span even when it
    # technically "succeeds" (returns something that passes the CJK check).
    if deterministic_word:
        word = deterministic_word

    meaning_match = re.search(r"释义[：:]\s*(.+)", text)
    meaning = meaning_match.group(1).strip() if meaning_match else None
    if meaning in (None, "无", ""):
        meaning = None
    elif _CJK_RE.search(meaning):
        # Ignored the "English" instruction — safer to discard than store a
        # non-English value in an English-only field; the fallback chain
        # supplies one instead.
        meaning = None

    return word, meaning


def clean_idiom_meaning(meaning: str) -> str:
    """CC-CEDICT tags most chengyu entries with a trailing "(idiom)" or
    "(proverb)" (e.g. "dripping water penetrates the stone (idiom);
    constant perseverance yields success", "love at first sight (idiom)")
    — redundant on this deck, which already shows a 成语/谚语 badge on the
    card itself. Converts "literal (idiom); figurative" to the deck's own
    "literal (figurative)" convention, or just drops a trailing tag with
    nothing after it."""
    m = re.match(r"^(.*?)\s*\((?:idiom|proverb)\)\s*;\s*(.+)$", meaning, re.IGNORECASE)
    if m:
        return f"{m.group(1).strip()} ({m.group(2).strip()})"
    return re.sub(r"\s*\((?:idiom|proverb)\)\s*", " ", meaning, flags=re.IGNORECASE).strip()


def lookup_word_meaning(word: str) -> str | None:
    """CC-CEDICT lookup via tools/word_lookup.js — the dictionary-first half
    of a dictionary-first/LLM-fallback meaning lookup. Returns None on a
    miss (e.g. newer slang CC-CEDICT doesn't have) rather than raising, so
    the caller can fall back to generate_meaning()."""
    result = subprocess.run(
        [NODE_BIN, "tools/word_lookup.js", word],
        cwd=ANKI_HANZI_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    data = json.loads(result.stdout.strip().splitlines()[-1])
    return data.get("meaning")


def generate_meaning(word: str, idiom_style: bool = False) -> str:
    """LLM fallback for a word CC-CEDICT has no entry for. Same CJK-leak
    problem as generate_translation — asking for "English only" isn't
    reliably followed by this small model (measured: it answered entirely
    in Chinese for 内卷, ignoring the instruction) — so this needs the same
    detect-and-retry-with-multi-turn-correction fix, not just a bigger
    "please" in the prompt.

    idiom_style asks for "literal translation (figurative meaning)" —
    matching CC-CEDICT's own convention for chengyu it does have an entry
    for (e.g. "dripping water penetrates the stone (idiom); constant
    perseverance yields success") — needed specifically for the idioms
    deck's longer 谚语/sayings CC-CEDICT usually has no entry for at all, so
    this LLM fallback is their only source; a bare figurative gloss alone
    (e.g. just "to achieve great success" for 鲤鱼跃龙门) drops the literal
    image that's half the point of learning the saying."""
    if idiom_style:
        prompt = (
            f"用简短的英文解释中文成语/谚语\"{word}\"的意思，格式必须是："
            f"先给出直译，再在括号里给出它的比喻/实际含义。例如\"水滴石穿\"的"
            f"释义要写成\"dripping water wears through a stone (constant "
            f"perseverance yields success)\"这样的格式。只输出这一行英文释"
            f"义，不要输出拼音、例句或中文。"
        )
    else:
        prompt = f"用简短的英文解释中文词语\"{word}\"的意思，就像词典释义一样简洁。只输出英文释义，不要输出拼音或例句。"
    messages: list[dict] = [{"role": "user", "content": prompt}]
    meaning = ""
    for attempt in range(TRANSLATION_REPAIR_ATTEMPTS):
        out = llm().create_chat_completion(
            messages=messages,
            max_tokens=70,
            temperature=0.3,
        )
        meaning = out["choices"][0]["message"]["content"].strip()
        # Naturally quoting the word itself (e.g. '"内卷" refers to...') is
        # normal for a definition, not a leak — check for CJK outside that.
        if not _CJK_RE.search(meaning.replace(word, "")):
            return meaning
        messages.append({"role": "assistant", "content": meaning})
        messages.append({
            "role": "user",
            "content": "That is wrong — you answered in Chinese instead of English. Write the English definition only, with no Chinese characters at all.",
        })
    raise ValueError(f"meaning still contains Chinese after {TRANSLATION_REPAIR_ATTEMPTS} attempts: {meaning!r}")


def download_image(url: str) -> str:
    """Plain HTTP GET (not sb_request, which always json.loads()s the body
    and would break on binary) to a temp file for Vision to read."""
    fd, path = tempfile.mkstemp(suffix=".jpg")
    os.close(fd)
    req = urllib.request.Request(url)
    with urllib.request.urlopen(req, timeout=30, context=_SSL_CTX) as resp:
        with open(path, "wb") as f:
            f.write(resp.read())
    return path


def process_screenshot_queue(limit=None, settings=None):
    settings = settings if settings is not None else load_settings()

    # "extracted": the Claude routine has looked at the screenshot and
    # written word/meaning/sentence/translation — only pinyin, audio and
    # the card itself are left, which runs anywhere. "pending" rows still
    # need reading; only a local (Mac) run can do that itself, with OCR +
    # the local model, so the cloud leaves them for the routine.
    statuses = "extracted" if CLOUD else "extracted,pending"
    pending = sb_select_all(
        "screenshot_queue",
        f"select=id,status,storage_path,image_url,attempts,target_source,extracted_word,meaning,sentence,sentence_meaning&status=in.({statuses})",
    )
    if limit is not None:
        pending = pending[:limit]
    print(f"screenshot_queue: {len(pending)} pending.")

    existing_words = {row["word"] for row in sb_select_all("words_phrases", "select=word")}

    ok = failed = 0
    for item in pending:
        qid = item["id"]
        # Defensive default — pre-migration rows and anything else
        # unexpected fall back to random_words, the only deck this ever
        # targeted before the idioms upload button existed.
        target_source = item.get("target_source") or "random_words"
        voice = get_setting(settings, target_source, "voice")
        max_chars = get_setting(settings, target_source, "sentence_max_chars")
        result = {}

        def do_it(item=item, qid=qid, result=result, target_source=target_source, voice=voice, max_chars=max_chars):
            extracted = item.get("status") == "extracted"
            if extracted:
                word, screenshot_meaning = (item.get("extracted_word") or "").strip(), item.get("meaning")
                if not word:
                    raise ValueError("routine marked the screenshot extracted but left no word")
            else:
                image_path = download_image(item["image_url"])
                try:
                    raw_text = ocr_image(image_path)
                finally:
                    os.remove(image_path)
                word, screenshot_meaning = extract_word_and_meaning_from_ocr(raw_text)
                if not word:
                    raise ValueError(f"could not extract a word from OCR text: {raw_text[:200]!r}")

            if word in existing_words:
                # Not a failure — a legitimate skip, checked across all
                # words_phrases sources (not just random_words), since a
                # word already in e.g. idioms would still look like a
                # duplicate card in the deck browser either way.
                sb_update_by("screenshot_queue", "id", qid, {
                    "status": "done",
                    "extracted_word": word,
                    "error": "duplicate — word already exists in words_phrases",
                    "processed_at": datetime.now(timezone.utc).isoformat(),
                })
                sb_request("DELETE", f"/storage/v1/object/{MANDARIN_MEDIA_BUCKET}/{item['storage_path']}")
                result["skipped"] = word
                return

            # Priority: the screenshot's own definition (most authoritative
            # — literally what the dictionary app said for this word/sense)
            # > CC-CEDICT's generic first sense > LLM guess as a last resort.
            meaning = screenshot_meaning or lookup_word_meaning(word)
            if not meaning:
                if CLOUD:
                    raise ValueError(f"no meaning for {word!r} (routine left none, CC-CEDICT has none)")
                meaning = generate_meaning(word, idiom_style=(target_source == "idioms"))
            if target_source == "idioms":
                meaning = clean_idiom_meaning(meaning)
            note_id = next_negative_wp_note_id()
            # category only applies to the idioms deck, distinguishing a
            # fixed four-character 成语 ("idiom") from any other length
            # 谚语/saying — verified against every existing idioms-deck card
            # (all 4-character words are "idiom", everything else "saying",
            # no exceptions) rather than assumed.
            category = ("idiom" if len(word) == 4 else "saying") if target_source == "idioms" else None
            row = {
                "note_id": note_id,
                "source": target_source,
                "word": word,
                "pinyin": generate_word_pinyin(word),
                "meaning": meaning,
                "category": category,
                "picture_url": None,
                "card_id": note_id,
                "interval": 0,
                "reps": 0,
                "lapses": 0,
                "factor": DEFAULT_FACTOR,
                "queue": 0,
                "due": 0,
                "type": 0,
                "mod": int(time.time()),
                "learning_step": None,
            }
            sb_request("POST", "/rest/v1/words_phrases", body=row)

            # Generate the initial sentence/translation/audio immediately —
            # a fresh reps=0 card is invisible to refresh_words_phrases()'s
            # due-cycle scan indefinitely (is_due_today() returns False for
            # reps==0), same shape as today's hanzi_cards daily_words bug.
            if extracted and item.get("sentence"):
                sentence, sentence_meaning = item["sentence"], item.get("sentence_meaning") or ""
            else:
                sentence = generate_sentence(word, meaning, max_chars, richer=(target_source == "random_words"))
                sentence_meaning = generate_translation(sentence, word, meaning)
            sb_update_by("words_phrases", "note_id", note_id, {
                "example": sentence,
                "example_meaning": sentence_meaning,
                "example_pinyin": generate_pinyin(sentence),
                "example_audio_url": generate_audio_url(word, sentence, "wordphrase-sentence-audio", str(note_id), voice),
                "example_generated_at": datetime.now(timezone.utc).isoformat(),
            })

            sb_update_by("screenshot_queue", "id", qid, {
                "status": "done",
                "extracted_word": word,
                "note_id": note_id,
                "processed_at": datetime.now(timezone.utc).isoformat(),
            })
            existing_words.add(word)
            result["word"] = word
            result["note_id"] = note_id

            # Clean up the uploaded screenshot now that it's a real card —
            # screenshot_queue keeps extracted_word/note_id/created_at as
            # the audit trail even after the image itself is gone.
            sb_request("DELETE", f"/storage/v1/object/{MANDARIN_MEDIA_BUCKET}/{item['storage_path']}")

        label = item["image_url"].rsplit("/", 1)[-1]
        if with_retries(do_it, label, "screenshot_queue", str(qid)):
            if "skipped" in result:
                print(f"  {label}: skipped (duplicate word {result['skipped']!r})")
            else:
                print(f"  {label}: created {result['word']!r} (note_id {result['note_id']})")
            ok += 1
        else:
            sb_update_by("screenshot_queue", "id", qid, {
                "status": "failed",
                "attempts": (item.get("attempts") or 0) + MAX_ATTEMPTS,
                "processed_at": datetime.now(timezone.utc).isoformat(),
            })
            failed += 1
    return ok, failed, len(pending)


# --- Push notification (Web Push, for the iOS PWA) -------------------

def notification_enabled(toggle_id: str) -> bool:
    """On/off switch from the lab's Settings → Notifications
    (notification_toggles table). Defaults to on if it can't be read."""
    try:
        rows = sb_select("notification_toggles", f"select=enabled&id=eq.{toggle_id}")
        return bool(rows[0]["enabled"]) if rows else True
    except Exception as e:
        print(f"  (couldn't read notification setting, sending anyway: {e})")
        return True


def send_notification(title: str, body: str):
    from pywebpush import webpush, WebPushException

    if not notification_enabled("mandarin_nightly"):
        print("  (skipping notification — turned off in Settings)")
        return

    vapid_private = ENV.get("VAPID_PRIVATE_KEY")
    vapid_subject = ENV.get("VAPID_SUBJECT")
    if not vapid_private or not vapid_subject:
        print("  (skipping notification — VAPID keys not set in .env)")
        return
    if not re.match(r"^(mailto|https):", vapid_subject):
        vapid_subject = f"mailto:{vapid_subject}"

    subs = sb_select("push_subscriptions", "select=endpoint,p256dh,auth&app=eq.mandarin")
    for sub in subs:
        try:
            webpush(
                subscription_info={
                    "endpoint": sub["endpoint"],
                    "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]},
                },
                data=json.dumps({"title": title, "body": body}),
                vapid_private_key=vapid_private,
                vapid_claims={"sub": vapid_subject},
            )
        except WebPushException as e:
            # 404/410 means the subscription is stale (uninstalled, expired) — drop it.
            if e.response is not None and e.response.status_code in (404, 410):
                sb_request("DELETE", f"/rest/v1/push_subscriptions?endpoint=eq.{urllib.parse.quote(sub['endpoint'], safe='')}")
            else:
                print(f"  Notification failed: {e}")
        except Exception as e:  # bad VAPID config must not fail a finished run
            print(f"  Notification failed: {type(e).__name__}: {e}")


def build_deck_summary(settings: dict) -> tuple[str, int, int]:
    """Per-deck New/Learn/Due breakdown for the nightly notification,
    mirroring app/lab/hanzi/FlashcardTab.tsx's countDeck()/isNeverStudied()/
    isLearning()/isDueForReview() exactly, so the numbers match what the
    site itself would show first thing in the morning — before any
    studying has happened that day, so the client's "already introduced
    today" subtraction from the New cap is always zero at this point
    anyway, and doesn't need reproducing here."""
    def classify(cards: list[dict]) -> tuple[int, int, int]:
        new = learn = due = 0
        for c in cards:
            reps = c.get("reps") or 0
            typ = c.get("type")
            if reps == 0:
                new += 1
            elif typ in (1, 3):
                learn += 1
            else:
                dd = due_diff(c.get("mod"), c.get("interval"))
                if dd is not None and dd <= 0:
                    due += 1
        return new, learn, due

    hanzi_cards = sb_select_all("hanzi_cards", "select=reps,type,mod,interval")
    hsk3_cards = sb_select_all("hsk3_words", "select=reps,type,mod,interval&known=eq.true")
    wp_cards = sb_select_all("words_phrases", "select=reps,type,mod,interval,source&source=in.(random_words,idioms)")

    # Short labels/suffixes — the full names ("汉字 writing", "5 new · 3
    # learn · 153 due") were wide enough to get mid-line truncated in the
    # iOS notification.
    decks = [
        ("hanzi", "汉字", hanzi_cards),
        ("hsk3", "HSK3", hsk3_cards),
        ("random_words", "Random", [c for c in wp_cards if c["source"] == "random_words"]),
        ("idioms", "谚语/成语", [c for c in wp_cards if c["source"] == "idioms"]),
    ]

    def format_stats(new: int, learn: int, due: int) -> str:
        stats = []
        if new:
            stats.append(f"{new} new")
        if learn:
            stats.append(f"{learn} learn")
        if due:
            stats.append(f"{due} due")
        return " · ".join(stats)

    lines = []
    total_new = total_learn = total_due = 0
    for deck_key, label, cards in decks:
        new, learn, due = classify(cards)
        # Same per-day cap the site applies (see newCardAllowance there).
        new = min(new, get_new_cards_target(settings, deck_key))
        total_new += new
        total_learn += learn
        total_due += due
        if not (new or learn or due):
            continue
        lines.append(f"{label}: {format_stats(new, learn, due)}")

    total_line = f"Total: {format_stats(total_new, total_learn, total_due) or '0 due'}"

    return total_line + "\n\n" + "\n".join(lines), total_new, total_due


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--notify", action="store_true", help="send a push notification with the results")
    parser.add_argument(
        "--words-only", action="store_true",
        help="only regenerate hanzi daily_words (run after the authoring review routine)",
    )
    parser.add_argument(
        "--cloud", action="store_true",
        help="GitHub Actions run: no Kokoro fallback, and skip the steps that need the Mac "
             "(screenshot OCR and brand-new HSK cards, which use Apple Vision / the local model)",
    )
    parser.add_argument(
        "--local-only", action="store_true",
        help="Mac job: only the steps the cloud run skips (screenshots, new HSK cards); "
             "no heartbeat or notification, that's the cloud run's job",
    )
    args = parser.parse_args()
    global CLOUD
    CLOUD = args.cloud

    if args.local_only:
        settings = load_settings()
        s_ok, s_failed, s_count = process_screenshot_queue(args.limit, settings)
        h_added, h_failed, _ = replenish_hsk3_new_cards(args.limit, settings)
        print(f"local-only: screenshots {s_ok} ok / {s_failed} failed, hsk3 new cards +{h_added} ({h_failed} failed).")
        return

    # The main run creates new hanzi cards before the "Hanzi card authoring
    # review" routine (03:30 UTC) reorders/prunes their readings, so a new
    # card's daily_words were grouped for the draft reading order and stayed
    # misaligned until the next night (圈: words grouped juān/juàn/quān, shown
    # under quān/juàn/juān). A second launchd job
    # (com.adam.hanzi-words-resync) runs this mode after the routine;
    # refresh_hanzi's pronunciation_rechecked_since_words picks up exactly
    # the cards it changed. No heartbeat row or notification — that's the
    # main run's job.
    if args.words_only:
        ok, failed, _ = refresh_hanzi(args.limit, load_settings())
        sweep_orphaned_audio()
        print(f"words-only: {ok} updated, {failed} failed.")
        return

    # Each step used to run unguarded in one big try/except BaseException —
    # a step-level crash (e.g. sb_request exhausting its retries) aborted
    # every later step AND threw away the ok/failed counts already earned by
    # completed steps, leaving the night's notification as a bare "ran into
    # an error" even after several genuine successes. Now each step is
    # isolated: a crash skips just that one step (logged below) and every
    # other step still runs, so the final notification always reflects real
    # totals instead of an all-or-nothing pass/fail.
    steps_crashed = []
    run_started = datetime.now(timezone.utc)

    def run_step(name, fn, default):
        try:
            return fn(args.limit, settings)
        except Exception as e:
            print(f"ERROR: {name} step crashed ({type(e).__name__}: {e}), skipping to the next step.")
            steps_crashed.append(name)
            return default

    # A heartbeat row, independent of --notify — a Vercel cron watchdog
    # (/api/pipeline-watchdog) checks this table to catch the case this
    # script can never report on its own: it never even started (Mac
    # asleep/off/dead battery, launchd never fired, a broken venv). Best
    # effort on both ends — a Supabase hiccup here must never abort the
    # actual refresh work.
    run_id = None
    try:
        run_id = sb_insert("pipeline_runs", {})[0]["id"]
    except Exception as e:
        print(f"  (failed to record run start: {e})")

    def update_run(status: str, summary: str | None = None):
        if run_id is None:
            return
        try:
            patch = {"status": status}
            if summary is not None:
                patch["summary"] = summary
            if status != "running":
                patch["completed_at"] = datetime.now(timezone.utc).isoformat()
            sb_request("PATCH", f"/rest/v1/pipeline_runs?id=eq.{run_id}", body=patch)
        except Exception as e:
            print(f"  (failed to update run heartbeat: {e})")

    try:
        settings = load_settings()
    except BaseException:
        update_run("crashed", "Couldn't even load settings.")
        if args.notify:
            try:
                send_notification("Card update failed", "The daily card update couldn't even load settings.")
            except Exception as e:
                print(f"  Failure notification itself failed: {e}")
        raise

    # Screenshots (Apple Vision OCR) and brand-new HSK cards (local model)
    # need the Mac: in the cloud run they're left to its --local-only job.
    skip_on_cloud = lambda fn: (lambda _limit, _settings: (0, 0, 0)) if args.cloud else fn
    screenshot_ok, screenshot_failed, screenshot_count = run_step("screenshots", process_screenshot_queue, (0, 0, 0))
    hsk3_ok, hsk3_failed, hsk3_due = run_step("hsk3 refresh", refresh_hsk3, (0, 0, 0))
    hsk3_added, hsk3_add_failed, hsk3_shortfall = run_step("hsk3 replenish", skip_on_cloud(replenish_hsk3_new_cards), (0, 0, 0))
    wp_ok, wp_failed, wp_due = run_step("words_phrases refresh", refresh_words_phrases, (0, 0, 0))
    # Before the hanzi refresh, so a card that just gained a reading gets its
    # example words regrouped in the same run.
    run_step("hanzi readings", lambda _limit, _settings: sync_learned_readings(learned_index()), 0)
    hanzi_ok, hanzi_failed, hanzi_due = run_step("hanzi refresh", refresh_hanzi, (0, 0, 0))
    hanzi_added, hanzi_add_failed, hanzi_shortfall = run_step("hanzi replenish", replenish_hanzi_new_cards, (0, 0, 0))
    # Every refresh uploads new audio under a fresh timestamped path and
    # repoints the row, orphaning the previous clip. Sweep after all writing
    # steps so nothing this run just uploaded is touched.
    run_step("audio sweep", lambda _limit, _settings: sweep_orphaned_audio(), None)

    total_due = hsk3_due + wp_due + hanzi_due
    total_ok = screenshot_ok + hsk3_ok + wp_ok + hanzi_ok + hsk3_added + hanzi_added
    total_failed = (
        hsk3_failed + wp_failed + hanzi_failed + screenshot_failed
        + hsk3_add_failed + hanzi_add_failed
    )
    added_bits = []
    if hanzi_added:
        added_bits.append(f"+{hanzi_added} hanzi")
    if hsk3_added:
        added_bits.append(f"+{hsk3_added} hsk3")
    parts = []
    if added_bits:
        parts.append("added " + ", ".join(added_bits))
    parts.append(f"{total_ok} updated")
    parts.append(f"{total_due} due")
    if total_failed:
        parts.append(f"{total_failed} failed")
    if steps_crashed:
        parts.append(f"crashed: {', '.join(steps_crashed)}")
    if _eleven_state["disabled"]:
        parts.append(f"voice fell back to Kokoro ({_eleven_state['disabled']})")
    else:
        parts.append(f"ElevenLabs {_eleven_state['used']} credits")
    elapsed_min = round((datetime.now(timezone.utc) - run_started).total_seconds() / 60)
    parts.append(f"took {elapsed_min}m" if elapsed_min >= 1 else "took <1m")
    footer = " · ".join(parts)
    deck_new = deck_due = None
    try:
        deck_summary, deck_new, deck_due = build_deck_summary(settings)
        summary = deck_summary + "\n\n" + footer
    except Exception as e:
        print(f"  (failed to build deck summary: {e})")
        summary = footer
    update_run("issues" if (total_failed or steps_crashed) else "ok", summary)

    if args.notify:
        had_issues = total_failed or steps_crashed
        title = "Nightly run success" if not had_issues else "Nightly run issues"
        if deck_new is not None:
            body = f"{deck_new} new · {deck_due} due"
        else:
            body = footer
        send_notification(title, body)


if __name__ == "__main__":
    main()
