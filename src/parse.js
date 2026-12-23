import { createHash } from 'node:crypto';
import { createMarkdown } from './markdown.js';

export function planHash(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function normalizeText(text) {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function slugify(text) {
  const slug = text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'section';
}

/** Number of lines taken by a leading YAML front matter block, or 0. */
function frontMatterLines(lines) {
  if (lines[0] !== '---') return 0;
  const end = lines.findIndex((line, i) => i > 0 && (line === '---' || line === '...'));
  if (end < 0) return 0;
  const looksYaml = lines.slice(1, end).some((line) => /^[\w-]+\s*:/.test(line));
  return looksYaml ? end + 1 : 0;
}

const BLOCK_TYPES = { paragraph_open: 'paragraph', table_open: 'table', fence: 'code', code_block: 'code', blockquote_open: 'quote' };

/** Index of the token that closes the one at `from` (itself if it doesn't nest). */
function closing(tokens, from) {
  if (tokens[from].nesting !== 1) return from;
  let i = from + 1;
  while (tokens[i].nesting !== -1 || tokens[i].level !== tokens[from].level) i++;
  return i;
}

/**
 * The citable blocks of a token stream: top-level paragraphs, tables, code and
 * quotes, and each top-level list item. `first`/`last` are token indexes and
 * `list` is the enclosing list's opening token, for items.
 */
export function blockSpans(tokens) {
  const spans = [];
  let list = null;
  tokens.forEach((token, i) => {
    if (token.level === 0 && /^(bullet|ordered)_list_/.test(token.type)) list = token.nesting === 1 ? token : null;
    const item = token.level === 1 && token.type === 'list_item_open' && list;
    const type = item ? 'item' : token.level === 0 && BLOCK_TYPES[token.type];
    if (type) spans.push({ type, first: i, last: closing(tokens, i), list: item ? list : null });
  });
  return spans;
}

/**
 * Blocks with ids, line ranges and, when a paragraph ending in ":" introduces a
 * list, table, code block or quote, that paragraph's id as `lead`.
 */
function sectionBlocks(sectionId, spans, tokens, lines) {
  let lead = null; // { id, list } of the lead-in still in effect
  return spans.map((span, i) => {
    const [start, mapEnd] = tokens[span.first].map;
    let end = mapEnd;
    while (end > start + 1 && !lines[end - 1].trim()) end--;
    const id = `${sectionId}.${i + 1}`;
    const source = lines.slice(start, end).join('\n');
    const block = { id, type: span.type, startLine: start + 1, endLine: end, source };

    if (lead && span.type !== 'paragraph' && (lead.list === null || lead.list === span.list)) {
      block.lead = lead.id;
      lead.list = span.list ?? undefined; // only further items of this list
    } else {
      lead = span.type === 'paragraph' && /[:：][*_)]*$/.test(source.trim()) ? { id, list: null } : null;
    }
    return block;
  });
}

/**
 * Split Markdown into flat sections, one per top-level heading, plus a
 * "preamble" for text before the first heading. Line numbers are 1-based and
 * inclusive and refer to the normalized text.
 */
export function parsePlan(input) {
  const text = normalizeText(input);
  const lines = text.split('\n');
  if (lines.length && lines.at(-1) === '') lines.pop();

  // Blank out front matter so it isn't read as a heading; line numbers stay put.
  const skip = frontMatterLines(lines);
  const parsed = lines.map((line, i) => (i < skip ? '' : line)).join('\n');
  const tokens = createMarkdown().parse(parsed, {});

  const headings = [];
  tokens.forEach((token, i) => {
    if (token.type !== 'heading_open' || token.level !== 0) return;
    headings.push({
      level: Number(token.tag.slice(1)),
      title: tokens[i + 1].children
        .map((child) => (child.type === 'softbreak' || child.type === 'hardbreak' ? ' ' : child.content))
        .join('')
        .trim(),
      start: token.map[0],
      bodyStart: token.map[1],
    });
  });

  const starts = [...headings];
  const firstStart = headings.length ? headings[0].start : lines.length;
  if (lines.slice(0, firstStart).some((line) => line.trim())) {
    starts.unshift({ level: 0, title: '', start: 0, bodyStart: 0, preamble: true });
  }

  const spans = blockSpans(tokens);
  const used = new Map();
  const ancestors = [];
  const sections = starts.map((heading, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].start : lines.length;
    const base = heading.preamble ? 'preamble' : `s-${slugify(heading.title)}`;
    let n = (used.get(base) || 0) + 1;
    let id = n === 1 ? base : `${base}-${n}`;
    while (n > 1 && used.has(id)) id = `${base}-${++n}`;
    used.set(base, n);
    if (id !== base) used.set(id, 1);

    while (ancestors.length && ancestors.at(-1).level >= heading.level) ancestors.pop();
    const path = heading.preamble ? [] : [...ancestors.map((a) => a.title), heading.title];
    if (!heading.preamble) ancestors.push(heading);

    const inside = spans.filter(({ first }) => tokens[first].map[0] >= heading.start && tokens[first].map[0] < end);
    const blocks = sectionBlocks(id, inside, tokens, lines);
    if (heading.preamble && skip) {
      // Front matter was blanked for parsing; it is still citable text.
      blocks.unshift({ id: `${id}.0`, type: 'code', startLine: 1, endLine: skip, source: lines.slice(0, skip).join('\n') });
    }

    return {
      id,
      heading: heading.title,
      level: heading.level,
      path,
      startLine: heading.start + 1,
      endLine: end,
      source: lines.slice(heading.start, end).join('\n').replace(/\n+$/, ''),
      headingLines: heading.preamble ? 0 : heading.bodyStart - heading.start,
      blocks,
    };
  });

  return { text, hash: planHash(text), sections, frontMatterLines: skip };
}
