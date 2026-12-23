/**
 * The link between what is on screen and annotations: turning a DOM selection
 * into a target (block ids and offsets), and painting saved notes back.
 */
import { canonical, IGNORED } from './canon.js';

const visible = (root, selector) => [...root.querySelectorAll(selector)].filter((e) => !e.closest('[hidden]'));

function textNodes(element) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement.closest('.margin-note, del.diff')) nodes.push(node); // neither is the plan's text
  }
  return nodes;
}

/** The selected part of one element, as canonical offsets, or null. */
function selectedPart(element, range) {
  if (!range.intersectsNode(element)) return null;
  let offset = 0;
  let from = null;
  let to = null;
  let text = '';
  for (const node of textNodes(element)) {
    if (range.intersectsNode(node)) {
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : node.data.length;
      const part = node.data.slice(start, end);
      text += part;
      if (canonical(part)) {
        from ??= offset + canonical(node.data.slice(0, start)).length;
        to = offset + canonical(node.data.slice(0, end)).length;
      }
    }
    offset += canonical(node.data).length;
  }
  // Keep indentation: it is part of a quote of code.
  return from === null ? null : { from, to, text: text.replace(/^(\s*\n)+|\s+$/g, '') };
}

/**
 * What a selection refers to: original text if it touches any, otherwise the
 * generated content (summary, warm-up, diagram part, decide screen) it is on.
 */
export function targetOf(root, range) {
  if (!range || range.collapsed || !root.contains(range.commonAncestorContainer)) return null;
  const parts = visible(root, '[data-anchor]')
    .map((element) => ({ id: element.dataset.anchor, ...selectedPart(element, range) }))
    .filter((part) => part.text);
  if (parts.length) {
    return {
      parts: parts.map(({ id, from, to, text }) => ({ block: id, from, to, text })),
      quote: parts.map((p) => p.text).join('\n'),
    };
  }
  const made = visible(root, '[data-gen]')
    .map((element) => ({ ref: element.dataset.gen, text: selectedPart(element, range)?.text.trim() }))
    .filter((part) => part.text);
  if (!made.length) return null;
  return { gen: [...new Set(made.map((p) => p.ref))], quote: made.map((p) => p.text).join('\n') };
}

/** A DOM range for canonical offsets [from, to) across some elements. */
function rangeFor(elements, from, to) {
  const range = document.createRange();
  let offset = 0;
  let started = false;
  for (const node of elements.flatMap(textNodes)) {
    for (let i = 0; i < node.data.length; i++) {
      if (IGNORED.test(node.data[i])) continue;
      if (offset >= from && offset < to) {
        if (!started) range.setStart(node, i);
        started = true;
        range.setEnd(node, i + 1);
      }
      offset++;
    }
  }
  return started ? range : null;
}

/**
 * Highlight the notes visible under `root`; highlights don't change the DOM.
 * Returns where each one is: note id -> { element, range }.
 */
export function paint(root, annotations) {
  for (const element of root.querySelectorAll('.noted')) element.classList.remove('noted', 'noted-delete');
  const ranges = { note: [], 'note-delete': [] };
  const marks = new Map();
  const anchors = visible(root, '[data-anchor]');
  for (const note of annotations) {
    const kind = note.type === 'delete' ? 'note-delete' : 'note';
    const add = (element, range) => {
      if (range) ranges[kind].push(range);
      if (!marks.has(note.id)) marks.set(note.id, { element, range });
    };
    if (note.generated) {
      const elements = visible(root, '[data-gen]').filter((e) => note.generated.refs.includes(e.dataset.gen));
      const wanted = canonical(note.generated.selected);
      const at = canonical(elements.flatMap(textNodes).map((n) => n.data).join('')).indexOf(wanted);
      if (at >= 0) {
        // One ref can cover a heading and its paragraph: sit by the marked one.
        const range = rangeFor(elements, at, at + wanted.length);
        const element = elements.find((e) => e.contains(range.startContainer));
        element.classList.add('noted'); // a shape, not only a colour
        add(element, range);
      }
    }
    for (const element of anchors) {
      const id = element.dataset.anchor;
      if (!note.blockIds.includes(id)) continue;
      const block = element.closest('pre') ?? element;
      block.classList.add('noted');
      if (kind === 'note-delete') block.classList.add('noted-delete');
      const part = note.parts?.find((p) => p.block === id);
      // A note on generated content sits by that content when it is on screen.
      if (part) add(block, rangeFor([element], part.from, part.to));
      else if (!marks.has(note.id)) marks.set(note.id, { element: block, range: null });
    }
  }
  if (window.Highlight && CSS.highlights) {
    for (const [name, list] of Object.entries(ranges)) CSS.highlights.set(name, new Highlight(...list));
  }
  return marks;
}

/** Select an element's text, or the span of a sentence, as if by mouse. */
export function select(first, last = first) {
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(last, last.childNodes.length);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  (first.closest?.('[data-anchor], [data-gen]') ?? first).scrollIntoView({ block: 'nearest' });
  return range;
}

/** Blocks and generated content that can be picked from the keyboard. */
export const pickable = (root) => visible(root, '[data-gen], [data-anchor]').filter((e) => e.checkVisibility({ visibilityProperty: true }));
