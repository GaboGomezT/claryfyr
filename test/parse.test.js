import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlan } from '../src/parse.js';
import { renderSections } from '../src/render.js';

test('splits sections with stable ids, line ranges and source text', () => {
  const plan = parsePlan('Intro line.\n\n# Title\n\n## Risks\n\nText.\n\n## Risks\n\nMore.\n');
  assert.deepEqual(plan.sections.map((s) => s.id), ['preamble', 's-title', 's-risks', 's-risks-2']);
  const risks = plan.sections[2];
  assert.equal(risks.startLine, 5);
  assert.equal(risks.endLine, 8);
  assert.equal(risks.source, '## Risks\n\nText.');
  assert.deepEqual(risks.path, ['Title', 'Risks']);
  assert.deepEqual(plan.sections[1].blocks, []);
});

test('ignores headings inside code fences, quotes and lists', () => {
  const plan = parsePlan('# A\n\n```sh\n# not a heading\n```\n\n> ## quoted\n\n- # listed\n');
  assert.equal(plan.sections.length, 1);
  assert.match(plan.sections[0].source, /# not a heading/);
});

test('handles a plan with no headings', () => {
  const plan = parsePlan('just text\nmore text\n');
  assert.deepEqual(plan.sections.map((s) => [s.id, s.startLine, s.endLine]), [['preamble', 1, 2]]);
});

test('front matter is not a heading', () => {
  const plan = parsePlan('---\ntitle: x\n---\n# A\n\nbody\n');
  assert.deepEqual(plan.sections.map((s) => s.id), ['preamble', 's-a']);
  assert.match(renderSections(plan)[0].html, /title: x/);
  assert.equal(plan.sections[0].blocks[0].id, 'preamble.0');
});

test('ids stay unique when a heading looks like a numbered duplicate', () => {
  const ids = parsePlan('# A\n# A\n# A 2\n# A\n').sections.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('same content gives the same hash regardless of line endings', () => {
  assert.equal(parsePlan('# A\r\nb\r\n').hash, parsePlan('# A\nb\n').hash);
});

test('rendering escapes HTML, drops images and unsafe links, keeps reference links', () => {
  const plan = parsePlan(
    '# A\n\n<script>alert(1)</script>\n\n![x](https://evil.example/p.png)\n\n[bad](javascript:alert(1)) [ref][r]\n\n# B\n\n[r]: https://example.com\n',
  );
  const html = renderSections(plan)[0].html;
  assert.doesNotMatch(html, /<script|<img|href="javascript/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /href="https:\/\/example.com"/);
  assert.match(html, /data-lines="3-3"/);
});

test('blocks are paragraphs, top-level list items, tables and code, with line ranges', () => {
  const plan = parsePlan('# A\n\nText:\n\n3. one\n   - nested\n\n4. two\n\n| a |\n|---|\n| b |\n\n```\ncode\n```\n\n> quote\n');
  const blocks = plan.sections[0].blocks;
  assert.deepEqual(blocks.map((b) => [b.id, b.type, b.startLine, b.endLine]), [
    ['s-a.1', 'paragraph', 3, 3],
    ['s-a.2', 'item', 5, 6],
    ['s-a.3', 'item', 8, 8],
    ['s-a.4', 'table', 10, 12],
    ['s-a.5', 'code', 14, 16],
    ['s-a.6', 'quote', 18, 18],
  ]);
  assert.deepEqual(blocks.map((b) => b.lead), [undefined, 's-a.1', 's-a.1', undefined, undefined, undefined]);
  const html = renderSections(plan)[0].blocks.map((b) => b.html);
  assert.match(html[2], /^<ol start="4">\s*<li [^>]*data-block="s-a.3"[^>]*>\s*<p[^>]*>two<\/p>\s*<\/li>\s*<\/ol>/);
  assert.match(html[1], /nested/);
  assert.match(html[3], /<table[\s\S]*<\/table>/);
});

test('heading text keeps underscores and drops formatting', () => {
  assert.equal(parsePlan('## The `invoice_jobs` **table**\n').sections[0].heading, 'The invoice_jobs table');
});
