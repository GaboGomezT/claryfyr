/**
 * What changed in a plan since the reader last reviewed it, and the history
 * needed to tell. A "review" is identified by the file path or --id.
 */
import { parsePlan, planHash } from './parse.js';
import { renderSections } from './render.js';

const historyName = (key) => `history/${planHash(key)}.json`;

export function createHistory({ store, key, plan }) {
  const read = () => (key && store.read(historyName(key))) || {};
  const current = (annotations) => ({ hash: plan.hash, text: plan.text, annotations });
  return {
    read,
    /** Notes not sent yet: kept in case the file changes before they are. */
    unsent(annotations) {
      if (!key) return;
      let { last, unsent } = read();
      // Without a decision, the version noted before is still the comparison base.
      if (!last && unsent && unsent.hash !== plan.hash) last = { ...unsent, decision: null };
      store.write(historyName(key), { last, unsent: annotations.length ? current(annotations) : undefined });
    },
    decided(decision, annotations) {
      if (key) store.write(historyName(key), { last: { ...current(annotations), decision, at: Date.now() } });
    },
  };
}

// Spaces can matter (hard breaks, indented code): only trailing blank lines don't.
const body = (section) => section.source.replace(/(\n[ \t]*)+$/, '');
const pathKey = (section) => JSON.stringify(section.path);

/** Pair old and new sections: identical ones first, then by heading path. */
function pairSections(before, after) {
  const pairs = new Map(); // new -> old
  const free = new Set(before);
  const match = (same) => {
    for (const section of after) {
      if (pairs.has(section)) continue;
      const old = [...free].find((candidate) => same(candidate, section));
      if (!old) continue;
      pairs.set(section, old);
      free.delete(old);
    }
  };
  match((a, b) => pathKey(a) === pathKey(b) && body(a) === body(b));
  match((a, b) => pathKey(a) === pathKey(b));
  match((a, b) => body(a) === body(b));
  return { pairs, removed: [...free] };
}

/**
 * Where each section of `before` certainly is in `after`. Sections that could be
 * one of several (repeated headings, both edited) are left out, not guessed.
 */
function certainMatches(before, after) {
  const only = (list) => (list.length === 1 ? list[0] : null);
  const tests = [
    (a, b) => pathKey(a) === pathKey(b) && body(a) === body(b),
    (a, b) => pathKey(a) === pathKey(b),
    (a, b) => body(a) === body(b),
  ];
  const matches = new Map();
  for (const old of before) {
    for (const same of tests) {
      const found = only(after.filter((section) => same(old, section)));
      if (found && only(before.filter((section) => same(section, found)))) {
        matches.set(old.id, found.id);
        break;
      }
    }
  }
  return matches;
}

// Old text is for reading only: not tracked, not annotatable.
const inert = (html) => html.replace(/ data-(?:block|anchor|lines)="[^"]*"/g, '');

/** How much two blocks share, from 0 to 1: the words of both among all words. */
function likeness(a, b) {
  if (a.type !== b.type) return 0;
  const count = (block) => block.source.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const left = count(a);
  const rest = count(b);
  const total = left.length + rest.length;
  let shared = 0;
  for (const word of left) {
    const at = rest.indexOf(word);
    if (at < 0) continue;
    rest.splice(at, 1);
    shared++;
  }
  return total ? (2 * shared) / total : 0;
}

/**
 * What happened to each block of a section, in reading order: { id } for one that
 * is the same, { id, was } edited, { id, added }, and { was } for one removed.
 */
function compareBlocks(before, after) {
  // The best way to line both up: the same text counts most, then similar text.
  const width = after.length + 1;
  const score = Array((before.length + 1) * width).fill(0);
  const gain = before.map((a) => after.map((b) => {
    if (a.source === b.source) return 2;
    const like = likeness(a, b);
    return like >= 0.4 ? like : 0;
  }));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      const pair = gain[i][j] ? gain[i][j] + score[(i + 1) * width + j + 1] : 0;
      score[i * width + j] = Math.max(pair, score[(i + 1) * width + j], score[i * width + j + 1]);
    }
  }
  const result = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    const here = score[i * width + j];
    if (i < before.length && j < after.length && gain[i][j] && here === gain[i][j] + score[(i + 1) * width + j + 1]) {
      result.push(gain[i][j] === 2 ? { id: after[j].id } : { id: after[j].id, was: inert(before[i].html) });
      i++;
      j++;
    } else if (i < before.length && (j === after.length || here === score[(i + 1) * width + j])) result.push({ was: inert(before[i++].html) });
    else result.push({ id: after[j++].id, added: true });
  }
  return result;
}

/** Null when there is nothing earlier to compare with, or nothing changed. */
export function compareWithHistory(plan, history) {
  const { last, unsent } = history;
  const base = last ?? unsent;
  if (!base || base.hash === plan.hash) return null;
  const old = parsePlan(base.text);
  const rendered = new Map(renderSections(old).map((s) => [s.id, s]));
  const { pairs, removed } = pairSections(old.sections, plan.sections);
  const heading = (s) => s.heading || 'Introduction';

  const added = [];
  const edited = [];
  for (const section of plan.sections) {
    const before = pairs.get(section);
    if (!before) {
      added.push(section.id);
      continue;
    }
    const renamed = heading(before) !== heading(section);
    if (body(before) === body(section) && !renamed) continue;
    edited.push({ id: section.id, blocks: compareBlocks(rendered.get(before.id).blocks, section.blocks), ...(renamed && { oldHeading: heading(before) }) });
  }

  // Each note is located from the version it was written against.
  const feedback = (annotations, written, sent) => {
    const matches = certainMatches(written.sections, plan.sections);
    const gone = new Set(written === old ? removed.map((s) => s.id) : []);
    return annotations.map((a) => ({
      ...a,
      sent,
      currentSection: matches.get(a.sectionId) ?? null,
      removedSection: gone.has(a.sectionId) ? a.sectionId : null,
    }));
  };
  const stale = unsent && unsent !== base && unsent.hash !== plan.hash && unsent.hash !== base.hash ? unsent : null;

  return {
    decision: base.decision ?? null,
    at: base.at ?? null,
    added,
    edited,
    removed: removed.map((s) => ({ id: s.id, heading: heading(s), html: inert(rendered.get(s.id).html) })),
    feedback: [
      ...feedback(base.annotations, old, Boolean(base.decision)),
      ...(stale ? feedback(stale.annotations, parsePlan(stale.text), false) : []),
    ],
  };
}
