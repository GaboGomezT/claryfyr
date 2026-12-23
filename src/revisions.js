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

/** Null when there is nothing earlier to compare with, or nothing changed. */
export function compareWithHistory(plan, history) {
  const { last, unsent } = history;
  const base = last ?? unsent;
  if (!base || base.hash === plan.hash) return null;
  const old = parsePlan(base.text);
  const oldHtml = new Map(renderSections(old).map((s) => [s.id, inert(s.html)]));
  const { pairs, removed } = pairSections(old.sections, plan.sections);
  const heading = (s) => s.heading || 'Introduction';

  const added = [];
  const edited = [];
  const changedBlocks = [];
  for (const section of plan.sections) {
    const before = pairs.get(section);
    if (!before) {
      added.push(section.id);
      changedBlocks.push(...section.blocks.map((b) => b.id));
      continue;
    }
    if (body(before) === body(section) && pathKey(before) === pathKey(section)) continue;
    edited.push({ id: section.id, oldHtml: oldHtml.get(before.id) });
    // Text that now appears more often is new somewhere: flag each copy of it,
    // as there is no telling which one was added.
    const count = (blocks, source) => blocks.filter((b) => b.source === source).length;
    const fresh = section.blocks.filter((b) => count(section.blocks, b.source) > count(before.blocks, b.source));
    // If text was only taken away, every block of the section is worth a look.
    changedBlocks.push(...(fresh.length ? fresh : section.blocks).map((b) => b.id));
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
    removed: removed.map((s) => ({ id: s.id, heading: heading(s), html: oldHtml.get(s.id) })),
    changedBlocks,
    feedback: [
      ...feedback(base.annotations, old, Boolean(base.decision)),
      ...(stale ? feedback(stale.annotations, parsePlan(stale.text), false) : []),
    ],
  };
}
