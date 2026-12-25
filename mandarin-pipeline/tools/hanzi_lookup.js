#!/usr/bin/env node
/**
 * Local research helper for the 汉字 Anki deck. Wraps the `hanzi` npm package
 * (same author/dataset as hanzicraft.com) to pull raw candidate data for a
 * card's front/pronunciation/components/examples fields.
 *
 * This does NOT apply the simplicity rule, pick per-reading examples, or
 * resolve "No glyph available"/"N/A" edge cases — those stay human judgment
 * calls per prompt.md. hanzicraft.com/MDBG/Wiktionary remain the fallback
 * whenever this tool surfaces a gap.
 *
 * Usage:
 *   node hanzi_lookup.js <char1> [char2 ...]   Batch character research
 *   node hanzi_lookup.js --at <rank>           Character at frequency rank N
 *   node hanzi_lookup.js --frequency-entries   Jun Da's frequency list with readings
 *   node hanzi_lookup.js --verify-ranks        Audit cards/*.json rank tags
 *                                               against the offline corpus
 */

const fs = require('fs');
const path = require('path');

// hanzi.start() logs progress to console.log; silence it so stdout carries
// only the final JSON.
function withSilencedLog(fn) {
  const realLog = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = realLog;
  }
}

const hanzi = require('hanzi');
withSilencedLog(() => hanzi.start());

// getRadicalMeaning() only covers a curated list of canonical radicals — for a
// component that's itself an ordinary character (e.g. 乃, 攸) it returns 'N/A'
// even though the character has a real CC-CEDICT definition. Fall back to
// definitionLookup() (first sense) before giving up. Characters with no entry
// in either (e.g. 畐) correctly stay 'N/A' — that's a genuine gap requiring a
// Wiktionary fallback per prompt.md, not a bug.
function resolveMeaning(component) {
  if (component === 'No glyph available') return 'No glyph available';

  const radicalMeaning = hanzi.getRadicalMeaning(component);
  if (radicalMeaning !== 'N/A') return radicalMeaning;

  const defs = hanzi.definitionLookup(component);
  if (defs && defs.length > 0) {
    // The first entry/sense can be a bare cross-reference — 令's first entry
    // is the proper-noun Ling2 "see 令狐[Ling2 hu2]", its ling2 entry is all
    // cross-refs and ling3 is a niche classifier, while the real "to order"
    // sits in ling4. Pick the entry with the most real (non-cross-ref)
    // senses — the main reading almost always has the longest list —
    // preferring lowercase pinyin over capitalised proper-noun entries.
    let best = null;
    for (const d of defs) {
      const senses = d.definition.split('/').map((s) => s.trim()).filter((s) => s && !CROSS_REF_RE.test(s));
      if (senses.length === 0) continue;
      const score = senses.length + (/^[A-Z]/.test(d.pinyin) ? 0 : 1000);
      if (!best || score > best.score) best = { score, sense: senses[0] };
    }
    if (best) return best.sense;
    return defs[0].definition.split('/')[0];
  }

  return 'N/A';
}

function resolveComponents(componentChars) {
  return componentChars.map((c) => ({
    component: c,
    meaning: resolveMeaning(c),
  }));
}

// getExamples() keeps only the first CC-CEDICT entry per word, which is
// sometimes a bare cross-reference — e.g. 仿佛's "variant of 彷彿|仿佛[fang3
// fu2]" while its second entry is the real "to seem/as if", or 标识's only
// zhi4 entry "variant of 標誌|标志[biao1 zhi4]". daily_refresh.py's rarity
// filter (mirrors this regex) drops pure cross-refs, which silently cost 佛
// its fú reading and 识 its zhì reading. Resolve to the word's own non-
// cross-ref entry with the same pinyin, else the cross-ref target's.
const CROSS_REF_RE = /(?:^see |\bvariant of )\S+\[[^\]]+\]$/;
const isCrossRef = (definition) =>
  definition.split('/').every((s) => CROSS_REF_RE.test(s.trim()));

function resolveDefinition(word, pinyin, definition) {
  if (!isCrossRef(definition)) return definition;
  const samePinyin = (entries, p) =>
    (entries || []).find((e) => e.pinyin.toLowerCase() === p.toLowerCase() && !isCrossRef(e.definition));

  const own = samePinyin(hanzi.definitionLookup(word), pinyin);
  if (own) return own.definition;

  const m = definition.match(/(\S+)\[([^\]]+)\]$/);
  if (m) {
    const target = m[1].split('|').pop();
    const resolved = samePinyin(hanzi.definitionLookup(target), m[2]);
    if (resolved) return resolved.definition;
  }
  return definition;
}

// CC-CEDICT notes a noun's measure words at the end of the noun's own entry
// ("CL:條|条[tiao2],艘[sou1]"). Invert that: every noun that takes `char` as
// its measure word, with the reading `char` has there. The `hanzi` package
// has no search over definitions, so scan its dictionary file directly.
let cedictLines = null;
function nounsMeasuredBy(char) {
  cedictLines ??= require('hanzi/lib/data/cedict_ts.u8.js').split(/\r?\n/);
  const nouns = [];
  for (const line of cedictLines) {
    if (!line.includes('CL:') || !line.includes(char)) continue;
    const m = line.match(/^\S+ (\S+) \[([^\]]+)\] \/(.*)\/\s*$/);
    if (!m) continue;
    const senses = m[3].split('/');
    for (const cl of senses.filter((s) => s.startsWith('CL:')).join(',').replace(/CL:/g, '').split(',')) {
      const c = cl.match(/^(?:[^|[]+\|)?([^|[]+)\[([^\]]+)\]$/);
      if (!c || c[1] !== char) continue;
      nouns.push({
        simplified: m[1],
        pinyin: m[2],
        definition: senses.filter((s) => !s.startsWith('CL:')).join('/'),
        reading: c[2],
      });
      break;
    }
  }
  return nouns;
}

function lookupCharacter(char) {
  if (!hanzi.ifComponentExists(char) && hanzi.getPinyin(char).length === 0) {
    return { character: char, error: 'not found' };
  }

  const pinyin = hanzi.getPinyin(char) || [];
  const definitions = (hanzi.definitionLookup(char) || []).map((d) => ({
    pinyin: d.pinyin,
    definition: d.definition,
  }));

  const once = hanzi.decompose(char, 1);
  const radical = hanzi.decompose(char, 2);

  const examplesRaw = hanzi.getExamples(char) || [[], [], []];
  const shapeExamples = (tier) =>
    (tier || []).map((w) => ({
      simplified: w.simplified,
      traditional: w.traditional,
      pinyin: w.pinyin,
      definition: resolveDefinition(w.simplified, w.pinyin, w.definition),
    }));

  const freq = hanzi.getCharacterFrequency(char);

  return {
    character: char,
    frequencyRank: freq ? parseInt(freq.number, 10) : null,
    pinyin,
    definitions,
    components: {
      once: resolveComponents(once.components),
      radical: resolveComponents(radical.components),
    },
    examples: {
      high: shapeExamples(examplesRaw[0]),
      medium: shapeExamples(examplesRaw[1]),
      low: shapeExamples(examplesRaw[2]),
    },
    measures: nounsMeasuredBy(char),
  };
}

function modeBatch(chars) {
  const result = {};
  for (const char of chars) {
    result[char] = lookupCharacter(char);
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

function modeAt(position) {
  const entry = hanzi.getCharacterInFrequencyListByPosition(String(position));
  if (!entry || !entry.character) {
    process.stdout.write(JSON.stringify({ position, error: 'not found' }, null, 2) + '\n');
    return;
  }
  const full = lookupCharacter(entry.character);
  process.stdout.write(JSON.stringify({ position: parseInt(position, 10), ...full }, null, 2) + '\n');
}

// Raw material for public/hanzi-frequency.json (see build_frequency.py):
// Jun Da's list (public/char-frequency.json) in order, with this package's
// readings and glosses. The package's own frequency list is that same list
// with 990 characters dropped: the traditional forms, but also a few
// simplified ones (甚 626, 覆 1823, 藉 2615), which shifted every later rank.
// So the ranks come from Jun Da, and only the traditional-only characters
// are left out (flagged here as simplified: false).
function modeFrequencyEntries() {
  const jd = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'char-frequency.json'), 'utf8'));
  const out = jd.map(({ c }, i) => {
    const listed = hanzi.getCharacterFrequency(c);
    // Asked for a traditional form, the package answers with its simplified
    // character's entry (這 -> 这), so only an entry for this very character counts.
    if (listed && listed.character === c) {
      return { rank: i + 1, character: c, simplified: true, pinyin: listed.pinyin, meaning: listed.meaning };
    }
    // Kept only if some dictionary entry has it as its own simplified form
    // (甚, 覆, 藉), not only as the traditional form of another (這 -> 这).
    const own = (hanzi.definitionLookup(c) || []).filter((d) => d.simplified === c);
    const common = own.filter((d) => !/^[A-Z]/.test(d.pinyin));
    const defs = common.length ? common : own;
    return {
      rank: i + 1,
      character: c,
      simplified: defs.length > 0,
      pinyin: defs.map((d) => d.pinyin).join('/'),
      meaning: defs.map((d) => d.definition).join(', '),
    };
  });
  process.stdout.write(JSON.stringify(out) + '\n');
}

function modeVerifyRanks() {
  const cardsDir = path.join(__dirname, '..', 'cards');
  const files = fs.readdirSync(cardsDir).filter((f) => /^\d+_.+\.json$/.test(f));

  const mismatches = [];
  for (const file of files) {
    const full = path.join(cardsDir, file);
    const data = JSON.parse(fs.readFileSync(full, 'utf8'));
    const char = data.character;
    const cardRank = data.rank;
    const freq = hanzi.getCharacterFrequency(char);
    const corpusRank = freq ? parseInt(freq.number, 10) : null;
    if (corpusRank !== null && corpusRank !== cardRank) {
      mismatches.push({ file, character: char, cardRank, corpusRank });
    }
  }

  process.stdout.write(JSON.stringify({ totalCards: files.length, mismatches }, null, 2) + '\n');
}

function main() {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    console.error('Usage: node hanzi_lookup.js <char1> [char2 ...] | --at <rank> | --frequency-entries | --verify-ranks');
    process.exit(1);
  }

  if (args[0] === '--verify-ranks') {
    modeVerifyRanks();
    return;
  }

  if (args[0] === '--frequency-entries') {
    modeFrequencyEntries();
    return;
  }

  if (args[0] === '--at') {
    const position = args[1];
    if (!position || isNaN(parseInt(position, 10))) {
      console.error('Usage: node hanzi_lookup.js --at <rank>');
      process.exit(1);
    }
    modeAt(position);
    return;
  }

  modeBatch(args);
}

main();
