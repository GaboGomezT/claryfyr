/**
 * Annotations, anchored to the original plan text. The page says which rendered
 * characters were selected; line numbers and context are worked out here.
 */
import { randomBytes } from 'node:crypto';
import { canonical } from './client/canon.js';
import { LABELS } from './client/labels.js';
import { alignBlock, renderedText } from './source-map.js';
import { describe } from './generated.js';

export const TYPES = ['comment', 'delete', 'label', 'general'];
const MAX_COMMENT = 20_000;
const MAX_QUOTE = 200_000;
const MAX_NOTES = 500;
const CONTEXT = 40;

export class BadRequest extends Error {
  status = 400;
}
const fail = (message) => {
  throw new BadRequest(message);
};

/** Join ranges of lines that touch or overlap. */
function mergeRanges(ranges) {
  const merged = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/** `sections` come from renderSections(); `view()` returns the guided view, if any. */
export function createAnchorer(plan, sections, view = () => null) {
  const planLines = plan.text.split('\n');
  // Everything that can be selected, in document order. Front matter (".0")
  // comes before the heading it may precede.
  const anchors = sections.flatMap((section) => {
    const front = section.blocks.filter((b) => b.id.endsWith('.0'));
    const rest = section.blocks.filter((b) => !b.id.endsWith('.0'));
    return [...front, section.headingAnchor, ...rest].filter(Boolean).map((block) => ({ ...block, section }));
  });
  const index = new Map(anchors.map((a, i) => [a.id, i]));

  const lineOf = (block, at) => block.startLine + block.source.slice(0, at).split('\n').length - 1;
  const lineRange = (ranges) => ranges.map(([a, b]) => planLines.slice(a - 1, b).join('\n')).join('\n…\n');
  const place = (section) => ({ sectionId: section.id, heading: section.heading || 'Introduction' });

  /** One selected block: its rendered offsets, turned into lines where possible. */
  function segment({ block: id, from, to, text }, previous) {
    const at = index.get(id);
    if (at === undefined || at <= previous) fail('unknown block in selection');
    const block = anchors[at];
    const rendered = canonical(renderedText(block.html));
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > rendered.length || from >= to) {
      fail('selection is out of range');
    }
    if (typeof text !== 'string') fail('nothing is selected');
    // Line numbers are exact only if the page and the source agree on the text.
    const map = canonical(text) === rendered.slice(from, to) ? alignBlock(block) : null;
    const edge = (k) => {
      if (!map) return null;
      const line = lineOf(block, map.first[k]);
      return line === lineOf(block, map.last[k]) ? { line, offset: map.first[k] } : null;
    };
    return { at, block, from, to, text, first: edge(from), last: edge(to - 1) };
  }

  /**
   * A selection in the original text. Only the blocks named are covered: a card
   * shows some blocks of a section, and the ones between were not selected.
   */
  function selection({ parts }) {
    if (!Array.isArray(parts) || !parts.length || parts.length > anchors.length) fail('nothing is selected');
    const runs = []; // neighbouring blocks
    let previous = -1;
    for (const part of parts) {
      const next = segment(part ?? {}, previous);
      if (runs.length && next.at === previous + 1) runs.at(-1).push(next);
      else runs.push([next]);
      previous = next.at;
    }
    const segments = runs.flat();
    const quote = runs.map((run) => run.map((s) => s.text).join('\n')).join('\n…\n');
    if (quote.length > MAX_QUOTE) fail('the selection is too long');
    const a = segments[0];
    const z = segments.at(-1);
    return {
      ...place(a.block.section),
      blockIds: segments.map((s) => s.block.id),
      ranges: runs.map((run) => [run[0].first?.line ?? run[0].block.startLine, run.at(-1).last?.line ?? run.at(-1).block.endLine]),
      quote,
      before: a.first ? a.block.source.slice(Math.max(0, a.first.offset - CONTEXT), a.first.offset) : '',
      after: z.last ? z.block.source.slice(z.last.offset + 1, z.last.offset + 1 + CONTEXT) : '',
      exact: runs.every((run) => run[0].first && run.at(-1).last),
      parts: segments.map((s) => ({ block: s.block.id, from: s.from, to: s.to })),
    };
  }

  /** What generated content was made from, to be kept with the note. */
  function cite(target) {
    if (!target?.gen || target.blockIds) return target;
    const found = [target.gen].flat().slice(0, 20).map((ref) => describe(ref, view(), sections)).filter(Boolean);
    if (!found.length) return target;
    return {
      gen: target.gen,
      quote: target.quote,
      label: [...new Set(found.map((f) => f.label))].join(' and '),
      blockIds: [...new Set(found.flatMap((f) => f.blockIds))],
    };
  }

  /** A note on generated content belongs to the text it was made from. */
  function generated(target) {
    const { gen, label, blockIds, quote } = cite(target);
    if (!Array.isArray(blockIds)) fail('unknown part of the summary');
    const blocks = blockIds.map((id) => anchors[index.get(id)] ?? fail('unknown block in selection'));
    blocks.sort((a, b) => a.startLine - b.startLine);
    const ranges = mergeRanges(blocks.map((b) => [b.startLine, b.endLine]));
    return {
      ...(blocks.length ? place(blocks[0].section) : { sectionId: null, heading: null }),
      blockIds: blocks.map((b) => b.id),
      ranges,
      quote: lineRange(ranges),
      before: '',
      after: '',
      exact: true,
      generated: { refs: [gen].flat(), label: String(label), selected: quote },
    };
  }

  function anchor(target) {
    if (target?.general) return { sectionId: null, heading: null, blockIds: [], ranges: [], quote: '', before: '', after: '', exact: true };
    if (!target?.gen) return selection(target ?? {});
    if (typeof target.quote !== 'string' || !target.quote.trim() || target.quote.length > MAX_QUOTE) fail('nothing is selected');
    return generated(target);
  }
  anchor.cite = cite;
  return anchor;
}

const text = (value) => (typeof value === 'string' ? value.slice(0, MAX_COMMENT) : '');

const MAX_DRAFTS = 50;

/**
 * The saved notes of one plan: annotations, plus the text still being typed in
 * each editor. `version` changes with the annotations and `draftVersion` with
 * the typing, so that nothing the reader hasn't seen is dropped by a decision.
 */
export function createNotes({ store, hash, anchor, onChange = () => {} }) {
  const name = `drafts/${hash}.json`;
  const saved = store.read(name);
  let notes = {
    version: saved?.version ?? 0,
    draftVersion: saved?.draftVersion ?? 0,
    annotations: Array.isArray(saved?.annotations) ? saved.annotations : [],
    drafts: saved?.drafts ?? {},
  };

  const save = (next) => {
    store.write(name, next);
    notes = next;
  };
  const without = (key) => Object.fromEntries(Object.entries(notes.drafts).filter(([k]) => k !== key));
  /** Save the annotations, closing only the draft they came from. */
  const change = (annotations, draftKey) => {
    save({ ...notes, version: notes.version + 1, annotations, drafts: without(draftKey) });
    onChange(annotations);
  };

  return {
    get: () => notes,
    /** Notes an earlier run sent, which the reader hasn't kept or cleared yet. */
    alreadySent: () => notes.annotations.filter((a) => a.sent),
    markSent() {
      save({ ...notes, version: notes.version + 1, annotations: notes.annotations.map((a) => ({ ...a, sent: true, resend: false })) });
    },
    resolveSent({ keep }) {
      if (typeof keep !== 'boolean') fail('keep or clear?');
      change(
        keep
          ? notes.annotations.map((a) => (a.sent ? { ...a, sent: false, resend: true } : a))
          : notes.annotations.filter((a) => !a.sent),
      );
    },
    /** Drafts holding words that a decision would leave behind. */
    unfinished() {
      return Object.values(notes.drafts).filter(
        (d) => d.comment.trim() && d.comment !== notes.annotations.find((a) => a.id === d.id)?.comment,
      );
    },
    add({ type, label, comment, target, draftKey }) {
      if (!TYPES.includes(type)) fail('unknown annotation type');
      if (type === 'label' && !LABELS.some((l) => l.id === label)) fail('unknown label');
      if ((type === 'comment' || type === 'general') && !text(comment).trim()) fail('the comment is empty');
      // What was selected when the editor opened, not what it would mean now.
      const chosen = notes.drafts[draftKey]?.target ?? target;
      if (type === 'delete' && (chosen?.gen || chosen?.general)) fail('only original text can be marked for removal');
      if (notes.annotations.length >= MAX_NOTES) fail('too many annotations');
      const annotation = {
        id: randomBytes(8).toString('hex'),
        type,
        ...(type === 'label' && { label }),
        comment: text(comment),
        ...anchor(type === 'general' ? { general: true } : chosen),
      };
      change([...notes.annotations, annotation], draftKey);
    },
    update({ id, comment, draftKey }) {
      const found = notes.annotations.find((a) => a.id === id) ?? fail('that annotation no longer exists');
      if ((found.type === 'comment' || found.type === 'general') && !text(comment).trim()) fail('the comment is empty');
      // Rewritten, it is a note that hasn't been sent.
      const edited = { ...found, comment: text(comment), sent: false, resend: false };
      change(notes.annotations.map((a) => (a === found ? edited : a)), draftKey);
    },
    remove({ id }) {
      change(notes.annotations.filter((a) => a.id !== id));
    },
    /** Keep what is being typed, so a crash or closed tab doesn't lose it. */
    editing({ key, editing: draft }) {
      if (typeof key !== 'string' || !/^[\w-]{1,64}$/.test(key)) fail('unknown draft');
      const stored = Object.hasOwn(notes.drafts, key) ? notes.drafts[key] : null;
      if (!draft) {
        if (stored) save({ ...notes, draftVersion: notes.draftVersion + 1, drafts: without(key) });
        return;
      }
      // A late request must not replace newer text; a new draft needs its target.
      if (stored ? stored.seq > draft.seq : !TYPES.includes(draft.type)) return;
      const next = stored
        ? { ...stored, seq: draft.seq, comment: text(draft.comment) }
        : {
            key,
            seq: draft.seq,
            type: draft.type,
            id: draft.id,
            quote: draft.quote,
            target: anchor.cite(draft.target),
            comment: text(draft.comment),
          };
      let drafts = { ...notes.drafts, [key]: next };
      if (Object.keys(drafts).length > MAX_DRAFTS) {
        drafts = Object.fromEntries(Object.entries(drafts).filter(([k, d]) => k === key || d.comment.trim()));
      }
      const same = stored?.comment === next.comment;
      save({ ...notes, draftVersion: notes.draftVersion + (same ? 0 : 1), drafts });
    },
    clear() {
      save({ ...notes, version: notes.version + 1, annotations: [], drafts: {} });
    },
  };
}
