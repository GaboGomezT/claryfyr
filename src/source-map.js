/**
 * Line up a block's rendered text with its Markdown source, so that a selection
 * in the page can be given real line numbers. The alignment is used only when
 * it is exact; otherwise the caller falls back to the whole block.
 */
import { canonical, IGNORED } from './client/canon.js';

// Characters that may be Markdown syntax, and so absent from the rendered text.
const MARKUP = /[*_`~\\|#>]/;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', mdash: '—', ndash: '–' };

const decodeEntity = (whole, name) => {
  if (name[0] !== '#') return ENTITIES[name] ?? whole;
  const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
};

/** The text a reader sees in a block's HTML (which we generated ourselves). */
export function renderedText(html) {
  return html.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot);/g, decodeEntity);
}

/**
 * Source characters that may be visible, as [{ c, at, literal }]: `at` is the
 * offset in `source`, and a literal (code) character is never syntax.
 */
function visibleCharacters(source, type) {
  const chars = [];
  let fence = null;
  let offset = 0;
  const literal = new Set(); // indexes in `chars` that are code, never markup
  const keep = (text, at, isCode) => {
    for (let i = 0; i < text.length; i++) {
      if (isCode) literal.add(chars.length);
      chars.push({ c: text[i], at: at + i });
    }
  };

  const lines = source.split('\n');
  lines.forEach((line, n) => {
    const at = offset;
    offset += line.length + 1;
    if (fence) {
      const close = line.trim();
      if (close.startsWith(fence) && /^(`+|~+)$/.test(close)) fence = null;
      else keep(`${line}\n`, at, true);
      return;
    }
    if (type === 'code') {
      const open = /^\s*(`{3,}|~{3,})/.exec(line);
      if (open && n === 0) fence = open[1];
      else keep(`${line}\n`, at, true); // front matter and indented code
      return;
    }
    if (type === 'table' && /^[\s|:-]+$/.test(line)) return;
    if (type === 'heading' && n > 0 && /^\s*(=+|-+)\s*$/.test(line)) return;
    // Only items and quotes carry markers: a paragraph line may start "7. " as text.
    const marker = type === 'item' || type === 'quote' ? /^\s*(?:>\s?)*\s*(?:(?:[-*+]|\d{1,9}[.)])(?:\s+|$))?/ : /^\s*/;
    const prefix = marker.exec(line)[0];
    const rest = line.slice(prefix.length);
    const open = /^(`{3,}|~{3,})/.exec(rest);
    if (open) fence = open[1];
    else keep(`${rest}\n`, at + prefix.length, false);
  });

  // Inline markup, outside code blocks and code spans.
  const text = chars.map((x) => x.c).join('');
  const drop = new Set();
  const replace = new Map();
  const code = new Set(literal);
  for (const m of text.matchAll(/(?<![`\\])(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g)) {
    for (let i = m.index; i < m.index + m[0].length; i++) code.add(i);
    for (let i = m.index + m[1].length; i < m.index + m[0].length - m[1].length; i++) literal.add(i);
  }
  const dropRange = (from, to) => {
    for (let i = from; i < to; i++) drop.add(i);
  };
  // [text](destination) and [text][reference]: only the text is visible.
  for (const m of text.matchAll(/\[((?:[^[\]]|\[[^\]]*\])*)\](\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\])/g)) {
    if (code.has(m.index)) continue;
    drop.add(m.index);
    dropRange(m.index + 1 + m[1].length, m.index + m[0].length);
  }
  for (const m of text.matchAll(/<([a-z][a-z0-9+.-]+:[^\s<>]*)>/gi)) {
    if (code.has(m.index)) continue;
    drop.add(m.index);
    drop.add(m.index + m[0].length - 1);
  }
  for (const m of text.matchAll(/&(#[xX]?[0-9a-fA-F]+|[a-z]+);/g)) {
    if (code.has(m.index)) continue;
    const decoded = decodeEntity(m[0], m[1]);
    if (decoded === m[0]) continue;
    replace.set(m.index, decoded);
    dropRange(m.index + 1, m.index + m[0].length);
  }

  return chars.flatMap((x, i) => {
    if (drop.has(i)) return [];
    const shown = replace.has(i) ? [...replace.get(i)] : [x.c];
    return shown.map((c) => ({ c, at: x.at, literal: literal.has(i) }));
  });
}

/**
 * Match the rendered characters to the source, reading in one direction. Only
 * syntax may be left over. Returns source offsets, or null if that fails.
 */
function match(source, rendered, step) {
  const offsets = new Array(rendered.length);
  let k = step > 0 ? 0 : rendered.length - 1;
  for (let i = step > 0 ? 0 : source.length - 1; i >= 0 && i < source.length; i += step) {
    const { c, at, literal } = source[i];
    if (c === rendered[k]) {
      offsets[k] = at;
      k += step;
    } else if (literal || !MARKUP.test(c)) return null;
  }
  return k === (step > 0 ? rendered.length : -1) ? offsets : null;
}

/**
 * For each character of the canonical rendered text, the earliest and latest
 * offset in the block's source it can come from; null when they don't line up.
 * Where "*" or "#" could be either text or syntax the two differ.
 */
export function alignBlock(block) {
  const source = [];
  for (const { c, at, literal } of visibleCharacters(block.source, block.type)) {
    if (!IGNORED.test(c)) for (let i = 0; i < c.length; i++) source.push({ c: c[i], at, literal });
  }
  const rendered = canonical(renderedText(block.html));
  const first = match(source, rendered, 1);
  const last = first && match(source, rendered, -1);
  return last ? { first, last } : null;
}
