const BLOCKS = 'p,li,h1,h2,h3,h4,h5,h6,td,th,blockquote,dt,dd,div,section';
const SKIP = 'pre,.no-read';

// A full stop after one of these doesn't end a sentence.
const ABBREVIATION = /(^|[\s([{«“"'])(e\.g|i\.e|vs|cf|approx|incl|fig|no|mr|mrs|ms|dr|prof|sr|sra|srta|p\. ?ej|ej|aprox|núm|pág|ee|u\.s)\.\s*$/i;
// A line that starts a list entry is a new sentence even without a full stop before it.
const ENTRY = /^[ \t]*(\d{1,3}[.)]|[-*+•])[ \t]/;

/**
 * Source line breaks are only wrapping, so they read as spaces. Each character
 * is replaced by exactly one, which keeps every offset.
 */
function unwrap(text) {
  return text.replace(/[\r\n\t\u2028\u2029]/g, (c, at) => (c === '\n' && ENTRY.test(text.slice(at + 1, at + 12)) ? '\n' : ' '));
}

/** [start, end) ranges of the sentences in a string, without surrounding space. */
export function sentenceRanges(text, lang = 'en') {
  const flat = unwrap(text);
  const segmenter = new Intl.Segmenter(lang, { granularity: 'sentence' });
  const ranges = [];
  let join = false;
  for (const { segment, index } of segmenter.segment(flat)) {
    if (!segment.trim()) continue;
    const start = index + segment.length - segment.trimStart().length;
    const end = index + segment.trimEnd().length;
    if (join) ranges.at(-1)[1] = end;
    else ranges.push([start, end]);
    // Also a bare number: the "8." of an entry in a wrapped paragraph.
    join = !segment.endsWith('\n') && (ABBREVIATION.test(segment) || /^\s*\d{1,3}\.\s*$/.test(segment));
  }
  return ranges;
}

/** Punctuation in code (`a. b`, `x?.y`) never ends a sentence. */
export const maskCode = (text) => text.replace(/[.!?]/g, 'x');

/**
 * Cut consecutive text runs (one block) at sentence boundaries. Returns, per
 * run, pieces of [text, sentenceIndex or -1].
 */
export function cutRuns(runs, ranges) {
  let offset = 0;
  return runs.map((run) => {
    const end = offset + run.length;
    const pieces = [];
    let at = offset;
    ranges.forEach(([from, to], i) => {
      const a = Math.max(from, at);
      const b = Math.min(to, end);
      if (b <= a) return;
      if (a > at) pieces.push([run.slice(at - offset, a - offset), -1]);
      pieces.push([run.slice(a - offset, b - offset), i]);
      at = b;
    });
    if (at < end) pieces.push([run.slice(at - offset), -1]);
    offset = end;
    return pieces;
  });
}

/**
 * Wrap every sentence under the `.readable` parts of `root` in spans, in
 * reading order. Returns [{ text, spans }].
 */
export function wrapSentences(root, lang) {
  const blocks = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent.closest('.readable') || parent.closest(SKIP) || parent.closest('[hidden]')) continue;
    const block = parent.closest(BLOCKS);
    if (blocks.at(-1)?.block !== block) blocks.push({ block, nodes: [] });
    blocks.at(-1).nodes.push(node);
  }

  const sentences = [];
  for (const { nodes } of blocks) {
    const runs = nodes.map((n) => n.data);
    const text = runs.join('');
    const masked = nodes.map((n) => (n.parentElement.closest('code') ? maskCode(n.data) : n.data)).join('');
    const ranges = sentenceRanges(masked, lang);
    const base = sentences.length;
    for (const [from, to] of ranges) sentences.push({ text: text.slice(from, to).replace(/\s+/g, ' ').trim(), spans: [] });
    cutRuns(runs, ranges).forEach((pieces, i) => {
      const parts = pieces.map(([value, index]) => {
        if (index < 0) return document.createTextNode(value);
        const span = document.createElement('span');
        span.className = 's';
        span.textContent = value;
        sentences[base + index].spans.push(span);
        return span;
      });
      nodes[i].replaceWith(...parts);
    });
  }
  return sentences;
}
